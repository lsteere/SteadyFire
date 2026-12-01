// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// KIT — services combined into one virtual service, of a TYPE we define
// ============================================================================
// design/Kit_Types_Design.md. Every kit has a type (endpoint_type_dict under
// the protocol 'Kit'); the type says which services fill it — by their
// HEADLINE cluster, no two members sharing one. The rule is
// shared/KitTypes.js, the same one the editor's pickers use.
//
// Membership mechanics are MemberContainer's; what is a kit's own is its type,
// its location, and keeping its calculated attributes in step with its members
// (syncCalcs).
// ============================================================================

import { MemberContainer } from './MemberContainer.js';
import { log } from '../../../shared/Utils.js';
import { parseId } from '../../../shared/cid.js';
import { COMMAND_STATUS } from '../../../shared/Shared.js';
import { CALC_KINDS, calcsFrom } from '../../../shared/Calc.js';
import { fittingTypes, memberProblem, kitProblem, headlineCluster, roleOf } from '../../../shared/KitTypes.js';
import { sweepCidReferences } from '../storage/CidReferences.js';
import { REMOVED_HOW } from './RemovedNames.js';

// A garage door takes 15–30 s to travel; the door sensor's report is the proof.
const _OPERATE_TIMEOUT_MS = 60000;

// The outcomes after which a press is on its way — coalesced included, since a
// press already in flight moves the door the same way.
const _PRESSED = new Set([COMMAND_STATUS.SENT, COMMAND_STATUS.VERIFIED, COMMAND_STATUS.COMMAND_PENDING]);

/**
 * A refusal whose i18n key the client says in its own words. `text` is the
 * English a routine's run report reads (error.message) — none, and it is the key.
 */
export class KitProblem extends Error {
    constructor({ key, role = null, text = null }) { super(text ?? key); this.i18n_key = key; this.role = role; }
}

export class Kit extends MemberContainer {
    constructor(app) {
        super(app, {
            label:         'Kit',
            table:         'kit',
            member_table:  'kit_member',
            id_column:     'kit_cid',
            member_column: 'endpoint_cid',
        });
    }

    async loadKits()             { return this.load(); }

    /** The shared load, then the kit's own columns, then a type for any kit without one. */
    async load() {
        await super.load();
        const rows = await this.app.Database.all(`SELECT kit_cid, location_id, endpoint_type_id FROM kit`);
        for (const r of rows) {
            const Kit_ = this.ITEMS[r.kit_cid];
            if (Kit_) Object.assign(Kit_, _extras(r));
        }
        await this._adoptUntyped();
        for (const kit_cid of Object.keys(this.ITEMS)) await this._refreshRoles(kit_cid);
    }

    /**
     * Which role each member fills and by which headline cluster, kept on the
     * kit (`Kit_.parts`, endpoint_cid → { role, cluster_id }) so a reader on the command path — the safety
     * interlock a kit type declares — can ask without a query.
     *
     * ★ DERIVED, NEVER STORED: a member's role is its headline cluster's role
     * (Kit_Types_Design.md §3.2). Recomputed on every path that changes
     * membership — load (which every outside change, the cid sweep and a
     * re-pair, ends in), create, addMember, removeMember — from the persisted
     * endpoint type, so an offline member keeps its role.
     */
    async _refreshRoles(kit_cid) {
        const Kit_ = this.ITEMS[kit_cid];
        if (!Kit_) return;
        const Type_    = this.typeOf(kit_cid);
        const clusters = await this._clustersOf(Kit_.members);
        Kit_.parts = {};
        Kit_.members.forEach((endpoint_cid, i) => {
            const role = roleOf(Type_, clusters[i])?.role;
            if (role) Kit_.parts[endpoint_cid] = { role, cluster_id: clusters[i] };
        });
    }

    /**
     * The members filling one role of a kit, in display order.
     *
     * @param {string} kit_cid
     * @param {string} role
     * @returns {string[]} endpoint_cids
     */
    membersInRole(kit_cid, role) {
        const Kit_ = this.ITEMS[kit_cid];
        return (Kit_?.members ?? []).filter(cid => Kit_.parts?.[cid]?.role === role);
    }

    /**
     * A kit with no type — one made before kit types (migration 3051) — takes
     * the first type its members make complete. One that fits none is deleted
     * through the normal path, its references swept, and named in the log: a
     * kit that is no type of kit is not allowed (2026-10-20).
     */
    async _adoptUntyped() {
        const untyped = Object.values(this.ITEMS).filter(K_ => K_.endpoint_type_id == null);
        if (untyped.length === 0) return;
        const Types_ = this.app.Dictionaries.kitTypes();
        let dropped = 0;
        for (const Kit_ of untyped) {
            const [Type_] = fittingTypes(Types_, await this._clustersOf(Kit_.members));
            if (Type_) {
                await this.app.Database.run(`UPDATE kit SET endpoint_type_id = ? WHERE kit_cid = ?`,
                    [Type_.endpoint_type_id, Kit_.kit_cid]);
                Kit_.endpoint_type_id = Type_.endpoint_type_id;
                log(this.app, 'INFO', 'Kit', `Kit "${Kit_.name}" is a ${Type_.name}`);
            } else {
                await this.remove(Kit_.kit_cid, REMOVED_HOW.MISSING);
                dropped++;
                log(this.app, 'WARN', 'Kit',
                    `Kit "${Kit_.name}" fits no kit type and was dissolved — its services are on their own again`);
            }
        }
        if (dropped) await sweepCidReferences(this.app, { reason: 'kit fits no type' });
    }

    /**
     * Each service's headline cluster, from its persisted endpoint type — known
     * for an offline service too. Null for one whose type is unknown.
     *
     * @param {string[]} endpoint_cids
     * @returns {Promise<Array<?number>>}
     */
    async _clustersOf(endpoint_cids) {
        if (endpoint_cids.length === 0) return [];
        const rows = await this.app.Database.all(
            `SELECT endpoint_cid, endpoint_type_id FROM device_service
              WHERE endpoint_cid IN (${endpoint_cids.map(() => '?').join(', ')})`, endpoint_cids);
        const typeOf = new Map(rows.map(r => [r.endpoint_cid, r.endpoint_type_id]));
        return endpoint_cids.map(cid => this._headlineCluster(cid, typeOf.get(cid)));
    }

    _headlineCluster(endpoint_cid, endpoint_type_id) {
        const { protocol } = parseId(endpoint_cid);
        return this.app.Dictionaries?.ENDPOINT_TYPE_DICT?.[protocol]?.[endpoint_type_id]?.primary_cluster_id ?? null;
    }

    /** A kit's type (shared/KitTypes.js shape), or null. */
    typeOf(kit_cid) {
        const id = this.ITEMS[kit_cid]?.endpoint_type_id;
        return id == null ? null : this.app.Dictionaries.kitType(id);
    }

    /**
     * ★ A KIT IS NEVER BORN INCOMPLETE (design/Save_Rules_Design.md §4.1). It
     * is made WITH its members, and refused unless they make a whole kit of
     * its type. Every check runs before anything is written; the kit, its type
     * and its members then go in one transaction — a create followed by adds
     * could fail part-way and leave exactly the incomplete kit this forbids.
     *
     * @param {string}   kit_cid
     * @param {string}   name
     * @param {number}   endpoint_type_id
     * @param {string[]} members - endpoint_cids, in display order
     */
    async create(kit_cid, name, endpoint_type_id, members) {
        const Type_ = this.app.Dictionaries.kitType(endpoint_type_id);
        if (!Type_) throw new KitProblem({ key: 'kit.problem_no_type' });
        const problem = kitProblem(Type_, await this._clustersOf(members));
        if (problem) throw new KitProblem(problem);

        const type_id = Number(endpoint_type_id);
        await this.app.Database.transaction(async (tx) => {
            await tx.run(`INSERT INTO kit (kit_cid, name, endpoint_type_id) VALUES (?, ?, ?)`,
                [kit_cid, name, type_id]);
            for (const [i, endpoint_cid] of members.entries()) {
                await tx.run(`INSERT INTO kit_member (kit_cid, endpoint_cid, sort_order) VALUES (?, ?, ?)`,
                    [kit_cid, endpoint_cid, i]);
            }
        });
        this.ITEMS[kit_cid] = { kit_cid, name, members: [...members], ..._extras({ endpoint_type_id: type_id }) };
        await this._refreshRoles(kit_cid);
        await this.syncCalcs(kit_cid);
        return this.ITEMS[kit_cid];
    }

    /**
     * A member joins — refused by name when its headline fills no role of the
     * type, one already filled, or a role already full. Its type's
     * calculated attributes follow.
     */
    async addMember(kit_cid, endpoint_cid) {
        const Kit_  = this._require(kit_cid);
        const Type_ = this.typeOf(kit_cid);
        const [cluster_id] = await this._clustersOf([endpoint_cid]);
        const problem = memberProblem(Type_, await this._clustersOf(Kit_.members), cluster_id);
        if (problem) throw new KitProblem(problem);
        await super.addMember(kit_cid, endpoint_cid);
        await this._refreshRoles(kit_cid);
        await this.syncCalcs(kit_cid);
    }

    async removeMember(kit_cid, endpoint_cid) {
        await super.removeMember(kit_cid, endpoint_cid);
        await this._refreshRoles(kit_cid);
        await this.syncCalcs(kit_cid);
    }

    /**
     * The kit's own settings. Each field is optional; an absent one is left as
     * it is, and null resets it to its default. The type is chosen when the kit
     * is made and never changes: its members were fitted to it.
     *
     * @param {string} kit_cid
     * @param {object} Change_
     * @param {string}  [Change_.name]
     * @param {?string} [Change_.location_id]
     */
    async updateKit(kit_cid, { name, location_id } = {}) {
        const Kit_ = this._require(kit_cid);
        if (name !== undefined) await this.rename(kit_cid, name);
        if (location_id !== undefined) {
            await this.app.Database.run(
                `UPDATE kit SET location_id = ? WHERE kit_cid = ?`, [location_id ?? null, kit_cid]);
            Kit_.location_id = location_id ?? null;
        }
        return Kit_;
    }

    // ========================================================================
    // CALCULATED ATTRIBUTES
    // ========================================================================

    /** Every kit's — at boot, once calculated attributes and Ranges are loaded. */
    async syncAllCalcs() {
        for (const kit_cid of Object.keys(this.ITEMS)) await this.syncCalcs(kit_cid);
    }

    /**
     * ★ BY CAPABILITY, LIKE A SINGLE SERVICE (shared/Calc.js calcsFrom,
     * 2026-10-29 — it was the kit TYPE's list, kit_type_calc_dict). Each kind
     * exists exactly while the members supply every input — the member whose
     * headline attribute is of the input's type (a temperature, a humidity) —
     * and on those inputs. An existing one on the same inputs is kept, its
     * name and Ranges with it; anything else the kit hosts goes.
     *
     * Sources are the members' CATALOG headlines, not the live index: an
     * offline member must not cost the kit its readings. That is also why this
     * may delete and Calc.syncNode never does — a member leaving is structural.
     */
    async syncCalcs(kit_cid) {
        const Calc = this.app.Calc;
        const Kit_ = this.ITEMS[kit_cid];
        if (!Calc || !Kit_) return;
        const sources = await this._headlineAttrs(Kit_.members);
        const hosted  = Calc.forHost(kit_cid);
        const keep    = new Set();
        const inputOf = (C_, role) => C_.inputs.find(input => input.role === role)?.source_cid;

        for (const { kind, inputs } of calcsFrom(sources)) {
            const Kind_  = CALC_KINDS[kind];
            const same = hosted.find(C_ => C_.kind === kind
                && Kind_.roles.every(({ role }) => inputOf(C_, role) === inputs[role]));
            if (same) { keep.add(same.calc_cid); continue; }
            try {
                const Made_ = await Calc.create({ name: Kind_.name, kind, host_cid: kit_cid, inputs });
                keep.add(Made_.calc_cid);
            } catch (error) {
                log(this.app, 'ERROR', 'Kit', `Could not make ${kind} on kit "${Kit_.name}"`, error);
            }
        }
        for (const C_ of hosted) {
            if (!keep.has(C_.calc_cid)) await Calc.delete(C_.calc_cid, REMOVED_HOW.MISSING);
        }
    }

    /** Each member's headline attribute: { attribute_cid, type } — type from the catalog. */
    async _headlineAttrs(endpoint_cids) {
        if (endpoint_cids.length === 0) return [];
        const rows = await this.app.Database.all(
            `SELECT endpoint_cid, endpoint_type_id FROM device_service
              WHERE endpoint_cid IN (${endpoint_cids.map(() => '?').join(', ')})`, endpoint_cids);
        const Dict = this.app.Dictionaries;
        return rows.map(r => {
            const { protocol } = parseId(r.endpoint_cid);
            const T_ = Dict?.ENDPOINT_TYPE_DICT?.[protocol]?.[r.endpoint_type_id];
            if (T_?.primary_cluster_id == null) return null;
            const attribute_id = T_.primary_attribute_id ?? 0;
            return {
                attribute_cid: `${r.endpoint_cid}.${T_.primary_cluster_id}.${attribute_id}`,
                type:          Dict.ATTRIBUTE_DICT?.[protocol]?.[T_.primary_cluster_id]?.[attribute_id]?.type ?? null,
            };
        }).filter(Boolean);
    }

    // ========================================================================
    // OPERATE — the one toggle of a kit that can only be PRESSED
    // ========================================================================

    /**
     * What `operate` would act on: the one member that can only be pressed (a
     * garage opener — DeviceService.getPressClusterCid) and the kit's
     * headline when it is a TWO-STATE reading (the door: Open / Closed), with
     * the two states. Null when the kit is not of that shape. Generic: no role
     * is named, any kit type shaped so works (design/Kit_Types_Design.md).
     */
    async operable(kit_cid) {
        const Kit_ = this.ITEMS[kit_cid];
        if (!Kit_) return null;
        const DS = this.app.DeviceService;
        const press = Kit_.members.map(m => DS.getPressClusterCid(m)).filter(Boolean);
        if (press.length !== 1) return null;
        const heads = await this._headlineAttrs(Kit_.members);
        const head  = headlineCluster(this.typeOf(kit_cid), heads.map(h => _clusterOf(h.attribute_cid)));
        const Head_ = heads.find(h => _clusterOf(h.attribute_cid) === head);
        if (!Head_) return null;
        const { protocol, cluster_id, attribute_id, endpoint_cid } = parseId(Head_.attribute_cid);
        const type_id = DS.getEndpoint(endpoint_cid)?.endpoint_type_id ?? 0;
        const states  = [...new Set(Object.values(this.app.Dictionaries.adapterValues(
            protocol, cluster_id, attribute_id, type_id)).map(R_ => String(R_.internal_value)))];
        if (states.length !== 2) return null;
        return { press_cid: press[0], head_cid: Head_.attribute_cid, states };
    }

    /**
     * Press the kit's opener to move its headline to the other state.
     *
     * @returns {Promise<{ state: string } | { status: string, message?: string }>}
     *          the state it reached, or the status of a press the server declined
     */
    async operate(kit_cid, source, context = null) {
        const Op_ = await this._operableNow(kit_cid);
        return this._pressTo(kit_cid, Op_, Op_.states.find(s => s !== Op_.now), source, context);
    }

    /**
     * Move the kit's headline to `want` (a routine's Open / Close) — pressing
     * ONLY when it is in the other state. ★ Already there is done, not a press:
     * the opener is a toggle, so pressing a closed door to "close" it opens it.
     *
     * @param {string} want - one of the headline's two states (operable().states)
     * @returns {Promise<{ state: string, already?: true } | { status: string, message?: string }>}
     */
    async operateTo(kit_cid, want, source, context = null) {
        const Op_ = await this._operableNow(kit_cid);
        if (!Op_.states.includes(String(want))) {
            throw new Error(`${this._nameOf(kit_cid)} has no state "${want}" — it is ${Op_.states.join(' or ')}`);
        }
        if (Op_.now === String(want)) return { state: Op_.now, already: true };
        return this._pressTo(kit_cid, Op_, String(want), source, context);
    }

    /**
     * operable() plus the headline's state now — REFUSED while that state is
     * unknown (offline, never reported): a blind press of a momentary switch
     * might open what the user meant to close.
     */
    async _operableNow(kit_cid) {
        const Op_ = await this.operable(kit_cid);
        if (!Op_) throw new KitProblem({ key: 'kit.problem_not_operable',
            text: `${this._nameOf(kit_cid)} has no opener and door to operate` });
        const DS  = this.app.DeviceService;
        const now = DS.readState(Op_.head_cid);
        if (now == null || !DS.isTargetAvailable(Op_.head_cid)) throw new KitProblem({ key: 'kit.problem_state_unknown',
            text: `${this._nameOf(kit_cid)} — its state is unknown, so it was not pressed` });
        return { ...Op_, now: String(now) };
    }

    /**
     * Press once; the proof is the headline reaching `want`, not the press's ack.
     *
     * ★ A PRESS THE SERVER DECLINED IS ANSWERED AT ONCE, with its status — an
     * interlock's refusal, a disabled opener, an override. Nothing was pressed,
     * so nothing will arrive to prove; waiting the full proof time hid the
     * refusal behind a timeout, from the card's toast and a routine's report.
     */
    async _pressTo(kit_cid, Op_, want, source, context) {
        const DS = this.app.DeviceService;
        const { cluster_cid, attribute_id } = parseId(Op_.head_cid);
        const proof = this.app.Event.awaitStateVerification(cluster_cid, attribute_id, want, _OPERATE_TIMEOUT_MS);
        let sent;
        try {
            sent = await DS.processClusterCommand(Op_.press_cid, 'Toggle', null, source, context);
        } catch (error) {
            this.app.Event.clearVerifyWaiter(cluster_cid, attribute_id);
            throw error;
        }
        if (!_PRESSED.has(sent?.status)) {
            this.app.Event.clearVerifyWaiter(cluster_cid, attribute_id);
            return sent;
        }
        this.app.Event.restartVerifyClock(cluster_cid, attribute_id);   // the door's time starts at the press
        const outcome = await proof;
        if (outcome.result !== 'verified') {
            throw new Error(`${this._nameOf(kit_cid)} did not reach ${want} — `
                + `no report within ${_OPERATE_TIMEOUT_MS / 1000} seconds`);
        }
        return { state: want };
    }

    _nameOf(kit_cid) {
        return this.ITEMS[kit_cid]?.name ?? 'The kit';
    }

    /** The kit a service belongs to, or null. There is at most one. */
    kitOf(endpoint_cid) {
        return this.containing(endpoint_cid)[0] ?? null;
    }

    getKit(kit_cid)              { return this.get(kit_cid); }
    getAllKits()                 { return this.getAll(); }

    async createKit(kit_cid, name, endpoint_type_id, members) { return this.create(kit_cid, name, endpoint_type_id, members); }
    async deleteKit(kit_cid)             { return this.remove(kit_cid, REMOVED_HOW.DELETED); }
}

function _clusterOf(attribute_cid) {
    return parseId(attribute_cid).cluster_id;
}

function _extras(row) {
    return {
        location_id:      row.location_id      ?? null,
        endpoint_type_id: row.endpoint_type_id ?? null,
    };
}
