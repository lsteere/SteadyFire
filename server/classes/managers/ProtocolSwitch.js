// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ProtocolSwitch.js — switching a protocol off, and forgetting its devices
// ============================================================================
// A protocol switched off on its settings page has no adapter, so nothing can
// report on its devices. Left in place they read as offline forever — every
// one a Current Issues card with a wrong "offline for" and an Ack that does
// nothing (the database still says online). So switching off FORGETS them, and
// is refused while anything the user built still depends on them.
//
//   describe(protocol)   what stands in the way, and what forgetting will do
//   forget(protocol)     removes every device of the protocol, the same way
//                        Remove does: names to the removed-records ledger,
//                        logic that used them flagged, memberships swept
//   downReason(protocol) why a protocol with devices on record is not running
//   switchingOff(patch)  which protocols a settings save turns off
//
// ★★ "DEPENDS ON" IS THE REGISTRY'S `block`, NOT A LIST HERE. The same rows
// that stop a re-pair stop a switch-off: routines, watches, groups, kits,
// interlocks. Everything else of a device's — favourites, its settings, its
// Ranges, a curve it follows, the calculated readings it is capable of — is its
// own, and goes with it. A watch on a calculated reading still blocks: the
// reading is looked through to its inputs (App.Calc), as a group or kit is.
//
// ★ A device the protocol still has COMES BACK if the protocol is switched on
// again: a YoLink account still lists it, and a Matter device left paired is
// still on the fabric. It returns as a NEW device, through the normal sync.
// Unpairing (Matter, `can_remove_node`) is what makes forgetting final, and it
// is offered only while the adapter can still reach the protocol.
// ============================================================================

import { log, cidName } from '../../../shared/Utils.js';
import { parseId, isProtocolCid, isGroupCid, isKitCid, recordCidOf, ENTITY } from '../../../shared/cid.js';
import { EVENTS } from '../../../shared/Shared.js';
import { CID_REFERENCES } from '../storage/CidReferences.js';
import { invokersOfRoutine } from '../client/command/_shared.js';
import { REMOVED_HOW } from './RemovedNames.js';

// What each owner prefix is, in the words the client labels it with.
const _KIND_BY_PREFIX = Object.freeze({
    [ENTITY.ROUTINE]:   'routine',
    [ENTITY.WATCH]:     'watch',
    [ENTITY.GROUP]:     'group',
    [ENTITY.KIT]:       'kit',
    [ENTITY.INTERLOCK]: 'interlock',
});

// The order "Delete these" runs in: whatever USES a record before the record,
// so nothing is left dangling for the moment between two deletes.
const _DELETE_ORDER = ['watch', 'routine', 'interlock', 'kit', 'group'];

// A pending timer blocks a re-pair (it decides WHEN something happens to that
// unit) but not this: it is a countdown, not something a person built, and
// forgetting the device cancels it.
const _TRANSIENT_PREFIXES = new Set([ENTITY.TIMER]);

// A reference that is not a device of any protocol — a mode a routine switches
// to, say. Deleting the record would take that with it, so it makes the record
// "needs editing" rather than deletable.
const _ELSEWHERE = '';

export class ProtocolSwitch {

    constructor(App) {
        this.App = App;
    }

    // ========================================================================
    // ASKING
    // ========================================================================

    /**
     * Why a protocol is not running, or null when it is (or is not one a
     * settings page switches). `section` is its settings key, which is also the
     * System Monitor subsystem the client opens to switch it back on.
     *
     * @param {?string} protocol
     * @returns {?{protocol: string, reason: 'off'|'not_started', section: string}}
     */
    downReason(protocol) {
        if (!protocol || this.App.adapterFor(protocol)) return null;
        const Class = this._classFor(protocol);
        if (!Class) return null;
        return {
            protocol,
            reason:  Class.isSwitchedOn(this.App.config) ? 'not_started' : 'off',
            section: Class.CONFIG_SECTION,
        };
    }

    /**
     * The protocols a settings save switches off — on now, off once `patch` is
     * merged. Each adapter states its own rule, so a section that defaults to
     * on (Matter) and one that defaults to off (YoLink) are both read right.
     *
     * @param {object} patch - a SYSTEM_CONFIG_SET patch
     * @returns {string[]}
     */
    switchingOff(patch) {
        const config = this.App.config;
        return this.App.SwitchableAdapters
            .filter(Class => {
                const section = Class.CONFIG_SECTION;
                if (!Object.hasOwn(patch ?? {}, section)) return false;
                const after = { ...config, [section]: { ...config?.[section], ...patch[section] } };
                return Class.isSwitchedOn(config) && !Class.isSwitchedOn(after);
            })
            .map(Class => Class.PROTOCOL);
    }

    /**
     * What switching this protocol off — or forgetting its devices — involves.
     *
     *   devices      how many devices will be forgotten
     *   blockers     the records that must go first; `deletable` ones use
     *                nothing but this protocol's devices and nothing else uses
     *                them, the rest need editing by hand
     *   owns_pairing the protocol pairs devices here (Matter), so they stay
     *                paired to this hub unless unpaired
     *   can_unpair   ...and the adapter can reach it now
     *   unreachable  (when can_unpair) devices that are offline, so the unpair
     *                cannot tell them — they will need a factory reset
     *
     * @param {string} protocol
     */
    async describe(protocol) {
        const Nodes_   = await this._nodesOf(protocol);
        const blockers = await this._blockers(protocol);

        const Adapter      = this.App.adapterFor(protocol);
        const owns_pairing = !!Adapter?.can_remove_node;
        const can_unpair   = owns_pairing && Adapter.isConnected();

        const unreachable = [];
        if (can_unpair) {
            for (const Row of Nodes_) {
                if (this.App.DeviceService.getNode(Row.node_cid)?.status !== 1) {
                    unreachable.push(await cidName(this.App, Row.node_cid));
                }
            }
        }

        return { protocol, devices: Nodes_.length, blockers, owns_pairing, can_unpair, unreachable };
    }

    // ========================================================================
    // FORGETTING
    // ========================================================================

    /**
     * Remove every device of this protocol from our records.
     *
     * Refused while anything blocks — the caller asked describe() first, but
     * something may have been built since. ⚠ Unpairing happens BEFORE the
     * adapter is stopped (it needs it), and the adapter is stopped BEFORE the
     * rows go, so no sync or event can re-add a device mid-forget.
     *
     * @param {string}  protocol
     * @param {object}  [options]
     * @param {boolean} [options.unpair] - tell each device to drop this hub
     * @returns {Promise<{forgotten: number}>}
     */
    async forget(protocol, { unpair = false } = {}) {
        const blockers = await this._blockers(protocol);
        if (blockers.length > 0) {
            throw new Error(
                `${protocol} cannot be switched off while ${blockers.length} ` +
                `record(s) still use its devices — deal with those first`);
        }

        const Nodes_  = await this._nodesOf(protocol);
        const Adapter = this.App.adapterFor(protocol);

        // On record first, as NODE_REMOVE does: an unpair's node-removed event
        // can arrive while we are still working, and that path can only say
        // 'missing'.
        for (const Row of Nodes_) {
            await this.App.Device.recordNodeRemoval(Row.node_cid, REMOVED_HOW.DELETED);
        }

        if (unpair && Adapter?.can_remove_node && Adapter.isConnected()) {
            for (const Row of Nodes_) {
                try {
                    await Adapter.removeNode(Row.node_id);
                } catch (error) {
                    // Forgotten all the same — the user chose to stop using it.
                    log(this.App, 'WARN', 'ProtocolSwitch',
                        `Could not unpair ${Row.node_cid}; forgetting it anyway: ${error.message}`);
                }
            }
        }

        if (Adapter) {
            await Adapter.disconnect().catch(error =>
                log(this.App, 'WARN', 'ProtocolSwitch', `${protocol} adapter did not stop cleanly: ${error.message}`));
        }

        for (const Row of Nodes_) {
            await this.App.SyncService.removeNodeByCid(Row.node_cid, REMOVED_HOW.DELETED);
            this.App.broadcastEvent(EVENTS.DEVICE_REMOVED, { node_cid: Row.node_cid });
        }

        log(this.App, 'INFO', 'ProtocolSwitch',
            `Forgot ${Nodes_.length} ${protocol} device(s)${unpair ? ' (unpaired where reachable)' : ''}`);
        return { forgotten: Nodes_.length };
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    _classFor(protocol) {
        return this.App.SwitchableAdapters.find(Class => Class.PROTOCOL === protocol) ?? null;
    }

    async _nodesOf(protocol) {
        const Rows_ = await this.App.Database.all(
            `SELECT node_cid, node_id FROM node WHERE node_cid LIKE ?`, [`${protocol}.%`]);
        return Rows_.filter(Row => parseId(Row.node_cid).protocol === protocol);
    }

    /**
     * Every record that uses one of this protocol's devices, named, with
     * whether "Delete these" may remove it.
     *
     * ⚠ FAILS CLOSED. An unreadable registry table throws, and a `block` entry
     * with no `owner` is a blocker nobody can delete — either way the switch
     * stays on rather than forgetting devices something still depends on.
     */
    async _blockers(protocol) {
        // owner cid → every cid it references through a `block` column. All of
        // them, not only this protocol's: whether the owner is deletable depends
        // on what ELSE it uses.
        const REFS = new Map();
        const unowned = [];

        for (const Reference of CID_REFERENCES) {
            if (Reference.on_remap !== 'block') continue;
            const where = Reference.where ? ` AND ${Reference.where}` : '';
            const Rows_ = await this.App.Database.all(
                `SELECT ${Reference.column} AS cid${Reference.owner ? `, ${Reference.owner} AS owner_cid` : ''}
                   FROM ${Reference.table} WHERE ${Reference.column} IS NOT NULL${where}`);

            for (const Row of Rows_) {
                const cid = recordCidOf(String(Row.cid));
                if (!cid) continue;
                if (!Reference.owner) {
                    if (this._protocolOf(cid) === protocol) unowned.push(`${Reference.table}.${Reference.column}`);
                    continue;
                }
                if (!Row.owner_cid || _TRANSIENT_PREFIXES.has(String(Row.owner_cid).split('.', 1)[0])) continue;
                if (!REFS.has(Row.owner_cid)) REFS.set(Row.owner_cid, new Set());
                REFS.get(Row.owner_cid).add(cid);
            }
        }

        // The protocols behind a reference. A group, kit or calculated reading
        // is looked through to what it is made of — a group's or kit's members
        // from its own references, a reading's inputs from App.Calc (its rows
        // are structural, not `block`); anything else that is not a device is
        // _ELSEWHERE.
        const protocolsOf = (cid, seen = new Set()) => {
            if (isProtocolCid(cid)) return new Set([this._protocolOf(cid)]);
            const Inner = isGroupCid(cid) || isKitCid(cid) ? REFS.get(cid)
                : cid.startsWith(`${ENTITY.CALC}.`)
                    ? new Set(Object.values(this.App.Calc?.CALCS?.[cid]?.inputs ?? {}).map(recordCidOf).filter(Boolean))
                    : null;
            if (!Inner || seen.has(cid)) return new Set([_ELSEWHERE]);
            seen.add(cid);
            const out = new Set();
            for (const inner of Inner) for (const p of protocolsOf(inner, seen)) out.add(p);
            return out;
        };

        // What a blocker is using of this protocol: its devices, and any group,
        // kit or calculated reading made of nothing else — that record has to
        // go, so whatever is aimed at it has to change too. A group that also
        // holds other devices does not count: dropping these members from it is
        // enough, and what is aimed at it carries on.
        const onlyThis = cid => {
            const Protocols_ = protocolsOf(cid);
            return Protocols_.size === 1 && Protocols_.has(protocol);
        };
        const blocker_cids = [...REFS.keys()].filter(owner_cid => [...REFS.get(owner_cid)].some(onlyThis));

        // Deletable: everything it uses is this protocol's...
        // Deletable: a kind "Delete these" knows how to remove, using nothing
        // but this protocol's devices...
        const deletable = new Set(blocker_cids.filter(owner_cid =>
            _KIND_BY_PREFIX[owner_cid.split('.', 1)[0]]
            && [...REFS.get(owner_cid)].every(onlyThis)));

        // ...no system routine (those cannot be deleted at all)...
        for (const owner_cid of [...deletable]) {
            if (!owner_cid.startsWith(`${ENTITY.ROUTINE}.`)) continue;
            const Row = await this.App.Database.get(
                `SELECT system_key FROM routine WHERE routine_cid = ?`, [owner_cid]);
            if (Row?.system_key != null) deletable.delete(owner_cid);
        }

        // ...and nothing outside the set uses it. Repeated until it settles,
        // because demoting one record can strand another that only it used.
        let changed = true;
        while (changed) {
            changed = false;
            for (const owner_cid of [...deletable]) {
                const users = await this._usersOf(owner_cid, REFS);
                if (users.some(user_cid => !deletable.has(user_cid))) {
                    deletable.delete(owner_cid);
                    changed = true;
                }
            }
        }

        const blockers = [];
        for (const owner_cid of blocker_cids) {
            const kind = _KIND_BY_PREFIX[owner_cid.split('.', 1)[0]] ?? 'other';
            blockers.push({
                cid:       owner_cid,
                kind,
                ...await this._nameAndPlace(owner_cid, kind),
                deletable: deletable.has(owner_cid),
            });
        }
        for (const column of new Set(unowned)) {
            log(this.App, 'ERROR', 'ProtocolSwitch', `${column} declares on_remap 'block' but no owner`);
            blockers.push({ cid: column, kind: 'other', name: column, open_cid: null, deletable: false });
        }

        // Unknown kinds last.
        const rank = kind => _DELETE_ORDER.includes(kind) ? _DELETE_ORDER.indexOf(kind) : _DELETE_ORDER.length;
        blockers.sort((a, b) => rank(a.kind) - rank(b.kind) || String(a.name).localeCompare(String(b.name)));
        return blockers;
    }

    // The records that would be left without this one if it were deleted.
    async _usersOf(cid, REFS) {
        const users = [];
        for (const [owner_cid, Cids] of REFS) {
            if (owner_cid !== cid && Cids.has(cid)) users.push(owner_cid);
        }
        if (cid.startsWith(`${ENTITY.ROUTINE}.`)) {
            const { watches, modes, routines } = await invokersOfRoutine(this.App, cid);
            users.push(...watches.map(Row => Row.watch_cid),
                       ...modes.map(Row => Row.mode_cid),
                       ...routines.map(Row => Row.routine_cid));
        }
        return users;
    }

    // An interlock has no name of its own (NAMELESS_ENTITIES): it is named by,
    // and opened at, the service it guards.
    async _nameAndPlace(owner_cid, kind) {
        if (kind === 'interlock') {
            const Row = await this.App.Database.get(
                `SELECT cluster_cid FROM service_interlock WHERE interlock_cid = ?`, [owner_cid]);
            const guarded = recordCidOf(Row?.cluster_cid ?? '') ?? null;
            return { name: guarded ? await cidName(this.App, guarded) : owner_cid, open_cid: guarded };
        }
        return { name: await cidName(this.App, owner_cid), open_cid: owner_cid };
    }

    _protocolOf(cid) {
        return parseId(cid).protocol ?? null;
    }
}
