// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CID REFERENCE REGISTRY
// ============================================================================
// Cids link records across the whole schema, but they are plain text — not
// foreign keys — so the database cannot enforce that a stored cid still points
// at something. When a node is removed, every row anywhere that names one of
// its endpoints or clusters is silently left behind.
//
// That used to be handled by listing tables by hand inside removeNode(). Each
// feature that added a cid-storing table (groups, kits, favorites, timers,
// service settings) added a new leak, because nobody remembered to go back and
// extend that list. The symptom was invisible: the UI resolves a member cid to
// a live service and skips what it cannot resolve, so a dead group member shows
// nowhere — until a routine fans a command out to it and fails.
//
// So the list is declared ONCE, here, and walked by one sweep:
//
//   CID_REFERENCES     every column in the schema that stores a cid, and what
//                      to do when the cid it holds no longer resolves
//   AUTHORITIES        for each kind of cid, the one table that decides whether
//                      it still exists
//   sweepCidReferences repairs every row the registry says is orphaned
//   auditCidCoverage   boot check — warns about any cid column the schema has
//                      and the registry does not, so the next such column
//                      cannot leak unnoticed
//   auditJsonCids      boot check — warns about any cid stored INSIDE one of
//                      the JSON columns, which hold values only
//   referencesTo       the registry read BACKWARDS — everything currently
//                      pointing AT one cid, which is what "what is using this
//                      service?" means
//
// THE REGISTRY IS READ IN BOTH DIRECTIONS. Forward (at deletion) it says what to
// repair; backward it says who is using a record right now. That second reading
// exists because the same omission kept recurring in the UI: a service was being
// driven or read by something its own behaviors page did not list, because each
// such relationship was surfaced by hand and the newest one always got missed.
// An override indicator switched a plug that had no idea; a contact sensor
// guarded a door lock and its page said nothing. Both are reference columns
// declared right here, so the list of them is not something the UI should be
// re-deriving by hand a third time.
//
// So every entry also declares `used_by` — where this reference SHOWS to the
// user. That is a second question from `policy`, and the two genuinely diverge:
// service_interlock.target_cid is `keep` (deleting the row would disarm a safety
// guard) yet is unmistakably a user-visible edge, while device_service.device_cid
// is `delete` yet is structural ownership nobody wants listed as "usage".
//
//   used_by: false             not an inbound usage edge, and the note says why
//   used_by: { shown_by }      a purpose-built renderer already covers it
//   used_by: { lens, kind,     rendered by the generic reverse walk:
//              owner,            lens  — 'controls' (this record DRIVES the
//              enabled_column }            subject) or 'watches' (it READS it)
//                                kind  — the row's label/glyph slug
//                                owner — the column holding the cid of whatever
//                                        is doing the using
//
// ⚠ DIRECTION IS NOT COSMETIC. An interlock READS its sensor, so on the sensor's
// page it belongs beside the watches; filing it under "what controls this" would
// state the opposite of what the rule does. A single undifferentiated "used by"
// bucket is the wrong shape for exactly that reason.
//
// auditCidCoverage demands `used_by` on every entry, so the next feature to
// reference a service has to answer "and where does that show?" — including
// answering "nowhere, deliberately", which is then on record rather than an
// omission nobody noticed.
//
// THE REGISTRY IS ALSO READ AT A RE-PAIR. A unit that came back from a factory
// reset under a new node id has one node segment of every cid here rewritten
// onto it, which is only safe while nothing the user authored sits on the
// incoming side — so every entry that can name a service says what a re-pair
// does to it:
//
//   on_remap: 'block'      a re-pair must not proceed while this row exists. It
//                          encodes a DECISION — when or whether something
//                          happens — and re-pointing it would silently change
//                          what the user's logic does. Group and kit membership
//                          count: they are read BY things that decide, so a
//                          routine fanning out to a group quietly does less.
//   on_remap: 'clear'      the row is cleaned up first, by its own `policy`
//                          (delete the row, or null out the pointer), and NAMED
//                          in the confirm dialog. Reserved for attachments that
//                          encode no decision, are restored in one gesture, and
//                          are visibly absent afterwards.
//   on_remap: 'structural' sync mints it; it says nothing about whether a human
//                          has been here.
//
// ⚠ THE THREE-WAY SPLIT IS NOT A CONVENIENCE, IT IS A CORRECTNESS RULE. Two of
// these tables key on the cid (`service_settings.endpoint_cid` is a PRIMARY KEY,
// `user_favorites` is PK (user_id, cid), and `timer` carries partial UNIQUE
// indexes on target_cid), so leaving an incoming row in place does not merely
// clutter — the rewrite collides with it and the whole re-pair rolls back. The
// columns with no such constraint are worse: the row survives, still pointing at
// a cid that now means the OLD device's role, and nothing errors. `clear` is how
// "there is nothing to reconcile" is MADE true instead of merely required.
//
// auditUsedByDeclarations demands on_remap wherever `accepts` includes 'endpoint'
// or 'node' — the only cid kinds that live under a node and can therefore be
// re-pointed. Anything undeclared is treated as `block`, which withholds the
// operation rather than quietly discarding something real.
//
// `block` is read a second time when a PROTOCOL is switched off
// (managers/ProtocolSwitch.js): the same rows are what must be dealt with
// before that protocol's devices can be forgotten. That reading needs to NAME
// the record doing the using, so every `block` entry declares `owner` — the
// column holding that record's cid. ownersReferencing reads the same field.
//
// Policies:
//   delete    the row is meaningless without its target (a group member, a
//             favorite, a pending timer) — drop it
//   null_out  the row survives, the pointer does not (a bridge link, an
//             optional indicator) — clear the column
//   flag      the row is user-authored logic that must NOT be deleted — mark it
//             dangling so the engine skips it and the user can re-point it.
//             Set-only by design, and now safely so: the flag means exactly one
//             thing (the target is GONE), which only a deletion can cause and
//             only a re-point can fix. It used to double as "target offline",
//             which is why a transient outage could set it and an unrelated
//             recovery could clear it; that meaning is derived from live node
//             status now and owns no column (migration 0015).
//             `flag_table` writes the flag on the record that OWNS the row: a
//             watch source holds the broken cid, but a source is not a thing the
//             user can see as broken — the watch is. Without it the only entry
//             that could describe watch_source was "keep", which delegated to a
//             flagger that only ran on node removal (see that entry).
//   keep      the sweep must NOT touch it. It is history, or another owner
//             already deletes it. The `note` says which — a "keep" entry is a
//             decision on record, not an omission.
//   or_member the row is ONE member of an OR-set, where the set as a whole is
//             the user's logic and a single member is not (the modes a watch may
//             fire in). Deleting a member while siblings remain changes nothing
//             — the target is gone, so that member could never pass again — so
//             the row goes and the watch keeps running on the rest. Deleting the
//             LAST member is a different act entirely: an empty set is not "no
//             constraint", it reads as no modifier at all, which would widen the
//             watch to every mode. So the last member is FLAGGED instead, using
//             the same flag_table/flag_column fields as `flag`.
//             `set_keys` names the columns that scope one set.
//             Both halves matter. Flagging every member makes deleting a mode
//             disable watches that gate on three others and were fine — the
//             engine loads only is_dangling = 0, so a flag is a shutdown, not a
//             note. Deleting every member silently rewrites what the user asked
//             for. Neither is a safe default for the whole column, which is why
//             the count decides per row.
//
// Safety rule: an authority table that is entirely empty is read as "unknown",
// never as "everything is gone". A protocol that failed to start or a partly
// restored database must not be able to trigger a mass purge.
// ★ The removed-records ledger (managers/RemovedNames.js) breaks the tie: in an
// empty table, a key the ledger names as removed IS gone. Without that, deleting
// the LAST kit, group or mode flagged nothing — the table was empty, so every
// routine aimed at it read as fine. Every ledger row is a delete we performed,
// so it cannot vouch for a purge that did not happen.
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { parseId, isProtocolCid, recordCidOf, ENTITY } from '../../../shared/cid.js';
import { EVENTS, COMMANDS } from '../../../shared/Shared.js';

// Commands that delete a record an AUTHORITY vouches for. Every one of them
// leaves rows elsewhere pointing at something that no longer exists, so each is
// a sweep trigger.
//
// A set walked by one hook, rather than a sweep call added to each handler: the
// per-handler version is what the whole registry exists to replace. Node removal
// is absent on purpose — it sweeps at the moment of removal (SyncService), where
// it also knows which node went, and this hook cannot improve on that.
//
// ⭐ SIX IS NOT AN ARBITRARY LIST — IT IS ONE PER DELETABLE AUTHORITY. Of the
// nine in AUTHORITIES below, three are protocol-owned and sweep through their
// own path (node via SyncService.removeNode, device via the endpoint reconcile
// in Device.js, endpoint has no delete command at all); the other six are
// reachable only by a wire command, and those six commands are exactly this set.
// Adding a tenth authority means adding its delete command here.
//
// ★ DELIBERATELY DECLARED, NOT DERIVED, and both derivations were measured.
// Hanging a `deleted_by` field on AUTHORITIES would make that structure answer a
// second question it does not otherwise ask, on three entries that would have to
// answer "no command". Deriving the name instead — every one of these happens to
// be `<authority>.delete` — would make the sweep depend on a command STRING, so
// naming the next one `.remove` would silently skip it with no list left to grep.
//
// ⚠ The bound on forgetting is what makes the plain list enough: Maintenance
// sweeps everything at boot+60s and every 6h, so a missing entry delays a repair
// rather than losing it. That is a tier below what auditCidCoverage guards — a
// missing REGISTRY entry is permanent, because nothing else ever looks.
const SWEEP_AFTER = new Set([
    COMMANDS.GROUP_DELETE,
    COMMANDS.KIT_DELETE,
    COMMANDS.ROUTINE_DELETE,
    COMMANDS.CURVE_DELETE,
    COMMANDS.MODE_DELETE,
    COMMANDS.SCHEDULE_ALLOW_DELETE,
    // A Tell Someone step's audience can name the person (migration 3073).
    COMMANDS.USER_DELETE,
    // The user's dates are saved as one list, so a Save can remove some.
    COMMANDS.CALENDAR_SET_CUSTOM,
    // An organizer entry deleted from the archive. A live entry's delete arrives
    // as a tombstone inside ORGANIZER_SYNC, which runs on every edit — far too often to
    // sweep after — so those wait for Maintenance's pass. Nothing shows the
    // stale favourite meanwhile: Home draws only entries that are still visible.
    COMMANDS.ORGANIZER_DELETE_ARCHIVED,
    COMMANDS.ORGANIZER_DELETE_CATEGORY,
]);

// ============================================================================
// AUTHORITIES — who decides whether a cid still exists
// ============================================================================

const AUTHORITIES = Object.freeze({
    endpoint: { table: 'device_service', column: 'endpoint_cid'      },
    device:   { table: 'device',         column: 'device_cid'        },
    node:     { table: 'node',           column: 'node_cid'          },
    group:    { table: 'cluster_group',  column: 'cluster_group_cid' },
    kit:      { table: 'kit',            column: 'kit_cid'           },
    routine:  { table: 'routine',        column: 'routine_cid'       },
    curve:    { table: 'curve',          column: 'curve_cid'         },
    calc:     { table: 'calc_reading',   column: 'calc_cid'          },
    range:    { table: 'range_',         column: 'range_cid'         },
    mode:     { table: 'mode',           column: 'mode_cid'          },
    sound:    { table: 'sound',          column: 'sound_cid'         },
    special_date: { table: 'special_date', column: 'special_date_cid' },
    schedule_allow: { table: 'schedule_allow', column: 'schedule_allow_cid' },
    // The account's key is named user_id but holds a cid ('User.…').
    user:     { table: 'user_account',   column: 'user_id'           },
    // An entry's key holds its cid ('Entry.…'). Deleting an entry is a tombstone
    // (deleted = 1) that stays so the delete can sync, so `where` says which rows
    // still EXIST. An archived entry exists: its favourite waits for it to come
    // back.
    organizer_entry: { table: 'organizer_entry', column: 'entry_id', where: 'deleted = 0' },
    organizer_item:  { table: 'organizer_item',  column: 'item_id' },
    organizer_category: { table: 'organizer_category', column: 'category_cid' },
});

// Entity cid prefix → authority. Prefixes absent here name records nothing
// references by cid (or nothing worth policing), and resolve to "untracked".
const _AUTHORITY_BY_PREFIX = Object.freeze({
    [ENTITY.DEVICE]:  'device',
    [ENTITY.GROUP]:   'group',
    [ENTITY.KIT]:     'kit',
    [ENTITY.ROUTINE]: 'routine',
    [ENTITY.CURVE]:          'curve',
    [ENTITY.CALC]:           'calc',
    [ENTITY.RANGE]:          'range',
    [ENTITY.MODE]:           'mode',
    [ENTITY.SOUND]:          'sound',
    [ENTITY.SPECIAL_DATE]:   'special_date',
    [ENTITY.SCHEDULE_ALLOW]: 'schedule_allow',
    [ENTITY.USER]:           'user',
    [ENTITY.ENTRY]:          'organizer_entry',
    [ENTITY.ITEM]:           'organizer_item',
    [ENTITY.CATEGORY]:       'organizer_category',
});

/**
 * Resolve any cid to the authority that backs it, plus the key to look up there.
 *
 * A protocol cid resolves at ENDPOINT depth on purpose: clusters and attributes
 * live only in memory, so "does this cluster exist" is really "does its endpoint
 * still exist", and device_service is the persistent record of that. Note this
 * keeps OFFLINE nodes intact — their device_service rows survive, so nothing
 * belonging to a node that is merely unreachable is ever treated as orphaned.
 *
 * The ":<attribute_id>" suffix a group watch source carries is stripped FIRST
 * (baseCid): the attribute lives in memory and has no authority, and probing the
 * suffixed string asks cluster_group for a key it never stores — so every
 * group-based watch source read as pointing at a deleted group and was flagged
 * dangling while the group sat there with all its members. The strip belongs here
 * rather than at each call site because this is the one place a stored cid is
 * turned into a lookup key.
 *
 * @param {string} cid
 * @returns {{authority: string, key: string}|null} null = not a cid we track
 */
export function referenceOf(cid) {
    // A fabric cid comes back null — nothing below it to orphan.
    const key = recordCidOf(cid);
    if (!key) return null;

    if (isProtocolCid(key)) {
        return { authority: parseId(key).endpoint_cid ? 'endpoint' : 'node', key };
    }

    const authority = _AUTHORITY_BY_PREFIX[key.split('.', 1)[0]];
    return authority ? { authority, key } : null;
}

// ============================================================================
// THE REGISTRY
// ============================================================================
// Order matters: entries cascade. Deleting a node's device rows orphans its
// device_service rows, which in turn orphans group members — so authorities are
// re-read for every entry and the owners are declared before the dependents.
//
// `accepts` lists the authorities a column may legitimately point at. A value
// resolving to anything else is left alone, which is what makes polymorphic
// columns (user_favorites.cid) safe to sweep.

export const CID_REFERENCES = Object.freeze([

    // ---- devices and services --------------------------------------------
    { table: 'device',         column: 'node_cid',    keys: ['device_cid'],
      policy: 'delete',   accepts: ['node'],
      on_remap: 'structural',   // sync mints it the moment a node is commissioned
      used_by: false,     // structural: a device BELONGS to a node, it does not use it
      note: 'device on a removed node' },

    { table: 'device_service', column: 'device_cid',  keys: ['endpoint_cid'],
      policy: 'delete',   accepts: ['device'],
      on_remap: 'structural',
      used_by: false,     // structural ownership, not usage
      note: 'service on a removed device' },

    { table: 'device_service', column: 'endpoint_cid',
      policy: 'keep',
      on_remap: 'structural',
      used_by: false,     // the record's own identity
      note: 'AUTHORITY — device_service is the record that a service exists' },

    { table: 'device',         column: 'bridge_cid',  keys: ['device_cid'],
      policy: 'null_out', accepts: ['device'],
      on_remap: 'structural',   // which bridge a child hangs off, written by sync
      used_by: { shown_by: 'device page — the bridge is part of how the device connects' },
      note: 'link to a removed bridge' },

    { table: 'service_settings', column: 'endpoint_cid', keys: ['endpoint_cid'],
      policy: 'delete',   accepts: ['endpoint'],
      // ⚠ PRIMARY KEY, so an incoming row does not merely survive a re-pair —
      // the rewrite collides with it. Cleared first, and named in the dialog.
      // ★ ONE EXCEPTION lives on this same row: level_curve_cid. A settings row
      //   carrying a curve link is a device FOLLOWING a curve, which blocks —
      //   RemapService checks that field directly, because the column below
      //   names the CURVE and so can never be found by walking cids backwards.
      on_remap: 'clear',
      used_by: false,     // the service's own settings row
      note: 'settings for a removed service' },

    // ★ The service named here is SWITCHED — on while the owner is held by a
    //   user override, off when the hold ends (UserOverride._fireIndicator).
    //   That is a driver with no watch, no routine and no mode in the loop, so
    //   until this was declared the indicator's own behaviors page showed
    //   nothing at all for it.
    //   ⭐⭐ 'group' IS IN `accepts`, and leaving it out was a live leak. The
    //   indicator may be a GROUP (a group cid, which _fireIndicator branches
    //   on; otherwise it is a SERVICE, migration 4013), and a column that does not accept the
    //   authority its value resolves to is skipped by every registry reader —
    //   so deleting that group left the pointer behind, _fireIndicator looked up
    //   a group that no longer existed and switched nothing, and neither the
    //   sweep, the group's behaviors page nor its delete dialog could see it.
    { table: 'service_settings', column: 'override_indicator_cid', keys: ['endpoint_cid'],
      policy: 'null_out', accepts: ['endpoint', 'group'],
      // A display link on another service's page: no decision, one picker to
      // restore, and plainly missing once gone.
      on_remap: 'clear',
      used_by: { lens: 'controls', kind: 'override_indicator', owner: 'endpoint_cid' },
      note: 'override indicator on a removed service' },

    { table: 'service_settings', column: 'level_curve_cid', keys: ['endpoint_cid'],
      policy: 'null_out', accepts: ['curve'],
      used_by: { shown_by: 'behaviors Controls lens — the curve row on the service' },
      note: 'reference to a removed curve' },

    // ---- safety interlocks -------------------------------------------------
    // ⚠ THE TWO COLUMNS TAKE OPPOSITE POLICIES, and mixing them up disarms a
    // safety guard, so both are spelled out.
    //
    // The GUARDED service going away makes the rule meaningless — there is
    // nothing left to refuse a command to — so the row goes with it. A KIT is
    // guarded like a service (its Open / Closed, keyed on the kit cid), so a
    // deleted kit takes its rules too, named in the delete's confirm.
    { table: 'service_interlock', column: 'cluster_cid', keys: ['interlock_cid'],
      owner: 'interlock_cid',
      policy: 'delete',   accepts: ['endpoint', 'kit'],
      on_remap: 'block',

      used_by: { shown_by: 'Safety Interlocks card on the guarded service or kit' },
      note: 'interlock guarding a removed service' },

    // ★★ THE CONDITION'S TARGET IS `keep`, AND MUST NEVER BE `delete`. Deleting
    // the row when the sensor is removed would silently UNGUARD the lock — the
    // watch_mod or_member mistake running in reverse, and far worse here,
    // because the failure is a bolt thrown into an open door frame rather than
    // a watch that stops firing.
    //
    // It is not `flag` either, which is what the rest of this file would lead
    // you to expect. A flag means "the engine skips this" everywhere else (see
    // the or_member note above: a flag is a shutdown, not a note) and skipping
    // is the one outcome a safety guard must never reach by losing track of a
    // sensor. Making a flag mean the OPPOSITE here — still loaded, always
    // refuse — would have inverted the word inside one table.
    //
    // ⚠ A `keep` note is normally a claim to verify rather than a decision on
    // record. THIS ONE IS VERIFIED: shared/Interlock.js permits only when the
    // condition MATCHES, and matchesCondition answers false for a null value,
    // so a deleted target is refused by the same path as an offline one, with
    // no flag involved. That was checked by breaking it. See migration 2044 for
    // the full argument.
    //
    // ★ `used_by` and `policy` part company here, which is why they are two
    //   fields. The policy is `keep` because forgetting a sensor must never
    //   disarm the guard; the reference is nonetheless one of the most important
    //   things a person can learn about that sensor — it is standing between a
    //   door and a thrown bolt — and its page used to say nothing, because
    //   Interlocks.getFor matches on the GUARDED service only.
    //
    //   The lens is 'watches', not 'controls': an interlock READS this service.
    //   Filing it under what CONTROLS the sensor would state the reverse of what
    //   the rule does.
    //
    //   ⚠ `accepts` is REQUIRED here even though the policy is `keep`. The sweep
    //     skips keep entries before it ever reads that field, so keep entries
    //     historically omitted it — but the reverse walk filters on it, and an
    //     entry missing it matches nothing and renders nothing, in silence. The
    //     boot audit now refuses that combination for exactly that reason.
    { table: 'service_interlock', column: 'target_cid',
      owner: 'interlock_cid',
      // A GROUP target (migration 5027) is "<group cid>:<attribute id>"; a
      // deleted group reads as no members and REFUSES, like a deleted sensor.
      policy: 'keep', accepts: ['endpoint', 'group'],
      // ★★ BLOCKS A RE-PAIR, and the reason is the same one that makes this
      // `keep` rather than `delete`: an interlock decides WHETHER a command is
      // allowed, and a guard that is not there looks exactly like a guard that
      // is. It is the one attachment whose loss is neither visible nor
      // recoverable.
      on_remap: 'block',
      used_by: { lens: 'watches', kind: 'interlock_target',
                 owner: 'cluster_cid', enabled_column: 'enabled' },
      note: 'fail-closed by construction — an unresolvable target REFUSES the ' +
            'command (shared/Interlock.js); deleting the row would disarm the guard' },

    { table: 'service_interlock', column: 'interlock_cid',
      policy: 'keep', used_by: false, note: 'identity of the interlock row itself' },

    // ---- containers -------------------------------------------------------
    { table: 'cluster_group_member', column: 'cluster_cid',
      keys: ['cluster_group_cid', 'cluster_cid'],
      owner: 'cluster_group_cid',
      policy: 'delete',   accepts: ['endpoint'],
      // Membership is not itself a decision, but it is READ by ones: a routine
      // fanning out to a group would quietly do less.
      on_remap: 'block',
      used_by: { shown_by: 'Group Membership card on the device page' },
      note: 'group member whose service is gone' },

    { table: 'cluster_group_member', column: 'cluster_group_cid',
      keys: ['cluster_group_cid', 'cluster_cid'],
      policy: 'delete',   accepts: ['group'],
      used_by: false,     // owned — the membership row belongs to the group
      note: 'membership of a removed group' },

    // ★ A kit is COMPOSITION, not usage: it presents its members as one
    //   service and decides nothing about them, so it is not a behavior edge
    //   and does not belong in either lens. It is still something a person needs
    //   to see: a member's device page says "Part of …" above its picture and
    //   links to the kit, whose own page lists and edits its members.
    { table: 'kit_member', column: 'endpoint_cid',
      keys: ['kit_cid', 'endpoint_cid'],
      owner: 'kit_cid',
      policy: 'delete',   accepts: ['endpoint'],
      on_remap: 'block',
      used_by: { shown_by: 'the "Part of …" line above the picture on the device page' },
      note: 'kit member whose service is gone' },

    // Where a reading shows on a service or kit (migration 3043). A display
    // choice: gone → the catalog's default takes over. 'level' (the worst
    // level) names no cid, so the sweep passes it by.
    { table: 'reading_placement', column: 'host_cid', keys: ['host_cid', 'item_key'],
      policy: 'delete',   accepts: ['endpoint', 'kit'],
      on_remap: 'clear',
      used_by: false,     // the service's own settings, shown on its own page
      note: 'placement on a removed service or kit' },

    { table: 'reading_placement', column: 'item_key', keys: ['host_cid', 'item_key'],
      policy: 'delete',   accepts: ['endpoint', 'calc'],
      on_remap: 'clear',
      used_by: false,     // as above — a kit member's reading is placed on the kit's own page
      note: 'placement of a reading that is gone' },

    { table: 'kit_member', column: 'kit_cid',
      keys: ['kit_cid', 'endpoint_cid'],
      policy: 'delete',   accepts: ['kit'],
      used_by: false,     // owned — the membership row belongs to the kit
      note: 'membership of a removed kit' },

    // ---- calculated readings ----------------------------------------------
    // A reading belongs to the service or kit that hosts it, and goes with it.
    // ★ on_remap 'structural' (2026-10-29): the sync makes a service's readings
    //   by capability the moment it is paired, so an incoming unit always has
    //   its own — 'block' would refuse every re-pair of a sensor that measures
    //   a temperature and a humidity. Calc.syncNode drops the duplicate after.
    { table: 'calc_reading', column: 'host_cid', keys: ['calc_cid'],
      owner: 'calc_cid',
      policy: 'delete',   accepts: ['endpoint', 'kit'],
      on_remap: 'structural',
      used_by: false,     // structural: listed on its host's page
      note: 'calculated reading on a removed service or kit' },

    { table: 'calc_reading', column: 'calc_cid',
      policy: 'keep', used_by: false, note: 'identity of the calculated reading itself' },

    { table: 'calc_input', column: 'calc_cid', keys: ['calc_cid', 'role'],
      policy: 'delete',   accepts: ['calc'],
      used_by: false,     // owned — deleted with its reading
      note: 'input of a removed calculated reading' },

    // ★ `keep`, not `delete`: the reading outlives an input it lost and reads
    // as no reading, exactly as it does while that input is offline — Calc
    // reads its inputs from the live index, and a removed service is in no
    // index. The Broken inventory names it.
    // ★ NOT a behavior (user decision, 2026-10-21): a calculated attribute
    //   works a value out and makes nothing happen, so it is listed where it is
    //   managed — Service/Kit Settings › Attributes — and a member names its kit
    //   ("Part of …"). A watch ON it is still a behavior and still listed.
    // ★ 'structural', as calc_reading.host_cid above. And so not a blocker of a
    //   protocol switch-off either: what a reading is MADE of is looked up in
    //   App.Calc there, which is how a watch on one still blocks.
    { table: 'calc_input', column: 'source_cid', keys: ['calc_cid', 'role'],
      owner: 'calc_cid',
      policy: 'keep',     accepts: ['endpoint'],
      on_remap: 'structural',
      used_by: { shown_by: 'Service/Kit Settings › Attributes sheet' },
      note: 'calculated reading whose input service is gone — it reads as no reading' },

    // ---- Ranges -----------------------------------------------------------
    // Which reading wears which Range. The reading going away (a service
    // removed, a calculated reading deleted) takes the attachment with it.
    // ★ NOT a behavior (user decision, 2026-10-21): a Range says what a value
    //   IS and never makes anything happen, so it is listed where it is chosen —
    //   the Attributes sheet's "Range: X" lines, a group's included. A watch on
    //   its bands is the behavior, and is listed as one.
    // A Range on a freshly paired stranger is a setting: cleared, and named.
    // Keyed by both columns (migration 3045). A state's duration is a reading
    // of its own, "<attribute_cid>~Open" (migration 3050); baseCid sees the
    // attribute underneath it.
    // A GROUP wears a Range for its members ("Group.<uuid>:<attr_id>"): the
    // group deleted takes it with it.
    { table: 'range_attach', column: 'value_cid', keys: ['value_cid', 'range_cid'],
      policy: 'delete',   accepts: ['endpoint', 'calc', 'group'],
      on_remap: 'clear',
      used_by: { shown_by: 'Service/Kit Settings › Attributes sheet' },
      note: 'Range on a reading that is gone' },

    { table: 'range_attach', column: 'range_cid', keys: ['value_cid', 'range_cid'],
      policy: 'delete',   accepts: ['range'],
      used_by: false,     // structural — the attachment belongs to its Range
      note: 'attachment of a removed Range' },

    { table: 'range_band', column: 'range_cid', keys: ['range_cid', 'band_id'],
      policy: 'delete',   accepts: ['range'],
      used_by: false,     // owned — deleted with its Range
      note: 'band of a removed Range' },

    { table: 'range_', column: 'range_cid',
      policy: 'keep', used_by: false, note: 'identity of the Range itself' },
    { table: 'special_date', column: 'special_date_cid',
      policy: 'keep', used_by: false, note: 'identity of the special date itself' },

    // ---- user state -------------------------------------------------------
    // ★ `endpoint`, not `device`. A real device's favorite is stored at SERVICE
    // granularity (migration 2081) — and before that migration this list was
    // simply WRONG: service favorites were already reachable, resolved to the
    // `endpoint` authority, and were therefore never swept, so one pointing at
    // a removed service survived forever. Retiring device favorites is what
    // makes the omission load-bearing rather than latent.
    // A person's notice for a date (design/Dates_Design.md §3.2): a special date
    // they chose to see, or a date entry shared with them whose notice they set.
    // Like a favourite it is one person's bookmark, so it neither drives nor
    // reads anything, and goes with what it names.
    { table: 'organizer_date_notice', column: 'subject_cid', keys: ['user_id', 'subject_cid'],
      policy: 'delete',   accepts: ['special_date', 'organizer_entry'],
      used_by: false,
      note: 'date notice for a date that is gone' },

    // A person's snooze of one line on Coming Up (migration 5048), theirs alone
    // like the notice above.
    { table: 'organizer_snooze', column: 'subject_cid', keys: ['user_id', 'subject_cid'],
      policy: 'delete',   accepts: ['special_date', 'organizer_entry', 'organizer_item'],
      used_by: false,
      note: 'snooze of a date that is gone' },

    // The skipped times of a repeating reminder (migration 5055), part of it.
    { table: 'organizer_date_skip', column: 'entry_id', keys: ['entry_id', 'skip_day'],
      policy: 'delete',   accepts: ['organizer_entry'],
      used_by: false,
      note: 'skipped day of a reminder that is gone' },

    // A reminder's category (migration 5049): a colour and a word on it. The
    // reminder outlives it, with none.
    { table: 'organizer_entry', column: 'category_cid', keys: ['entry_id'],
      policy: 'null_out', accepts: ['organizer_category'],
      used_by: false,
      note: 'reminder in a category that was deleted — now in none' },
    // The colour one person gave a category (migration 6004), gone with it.
    { table: 'organizer_category_color', column: 'category_cid', keys: ['user_id', 'category_cid'],
      policy: 'delete',   accepts: ['organizer_category'],
      used_by: false,
      note: 'colour of a category that was deleted' },
    { table: 'organizer_category', column: 'category_cid',
      policy: 'keep', used_by: false, note: 'identity of the category itself' },

    // A reminder that is a note on one year of a holiday or special date
    // (migration 5035). KEPT: the note is the person's own words, so a date
    // deleted, or its set switched off, leaves it standing as a one-time
    // reminder on its day under the date's name (user, 2026-12-09).
    { table: 'organizer_entry', column: 'special_date_cid', keys: ['entry_id'],
      policy: 'keep',     accepts: ['special_date'],
      used_by: false,     // one person's note — it neither drives nor reads anything
      note: 'note on a special date that was removed — it stands alone on its day' },

    { table: 'user_favorites', column: 'cid', keys: ['user_id', 'cid'],
      policy: 'delete',   accepts: ['endpoint', 'group', 'kit', 'routine', 'organizer_entry'],
      // No decision, one tap to restore, and its absence is visible on Home.
      // ⚠ PK is (user_id, cid), so an incoming favourite would collide.
      on_remap: 'clear',
      used_by: false,     // one person's bookmark — it neither drives nor reads
      note: 'favorite pointing at something removed' },

    // ---- runtime ----------------------------------------------------------
    // Only PENDING timers are dropped — a timer that already fired or was
    // cancelled is history and reads as such in the timer log.
    { table: 'timer', column: 'target_cid', keys: ['timer_cid'],
      owner: 'timer_cid',
      where: "status = 'active'",
      policy: 'delete',   accepts: ['endpoint', 'group'],
      // A pending timer decides WHEN something happens, so it blocks — even
      // though its own removal policy is `delete`. The two questions differ.
      on_remap: 'block',
      used_by: { shown_by: 'Active Timers card, on the home and device pages' },
      note: 'pending timer aimed at something removed' },

    // ---- user-authored logic: FLAGGED, never deleted ----------------------
    // A watch or routine the user wrote outlives the device it named, so it can
    // be re-pointed instead of silently vanishing. A routine step is flagged by
    // these entries alone, in the sweep every removal runs (node removal, and
    // ROUTINE_DELETE through SWEEP_AFTER); a watch by the same sweep, which
    // re-derives its flag (deriveWatchDangling). Either way an action aimed at
    // nothing must never quietly try to run.
    //
    // ⚠ THE 'mode' ARM WAS DEAD FOR THIS ENTRY'S WHOLE LIFE. A Change Mode step
    // kept its mode in `params` as {"mode_cid":…} and left target_cid NULL, so
    // nothing ever wrote the target this line already said it accepted — and
    // deleting a mode left every routine that switched into it pointing at a
    // record that was gone, with no flag and nothing in the Broken inventory.
    // auditCidCoverage could not catch it either: it finds cid columns by NAME,
    // and a cid inside a JSON blob has none. Migration 2091 moved it here. The
    // rule it now follows was already written above — this is the same leak, and
    // the same fix, as watch_mod's `value` array (see that entry).
    // A KIT is a target too: a garage kit's Open / Close (Kit.operateTo).
    // `owner` names the routine a mode's "Used by" lists (Mode.usedBy).
    { table: 'routine_action', column: 'target_cid',
      keys: ['routine_cid', 'execution_order'],
      owner: 'routine_cid',
      policy: 'flag', accepts: ['endpoint', 'group', 'kit', 'mode'],
      on_remap: 'block',
      used_by: { shown_by: 'behaviors Controls lens' },
      flag_column: 'is_dangling', broken_column: 'dangling_cid',
      note: 'action aimed at something removed' },

    // What a routine's If step TESTS (migration 3007). `flag`, never `delete`:
    // dropping a test when its sensor is removed would silently change what the
    // If decides — "all doors closed" quietly becoming "the other doors closed".
    // The flag lands on the If row itself, so the routine reports as broken and
    // the engine treats that If as unable to tell.
    //
    // ★ READS, so it is a 'watches' edge on the sensor's own page, beside the
    // interlocks. A subsystem test stores its key in subsystem_key, not here —
    // a subsystem is not a record that can be deleted.
    { table: 'routine_condition', column: 'target_cid',
      keys: ['routine_cid', 'execution_order'],
      owner: 'routine_cid',
      policy: 'flag', accepts: ['endpoint', 'group', 'mode'],
      on_remap: 'block',
      used_by: { lens: 'watches', kind: 'routine_condition', owner: 'routine_cid' },
      flag_table: 'routine_action', flag_column: 'is_dangling', broken_column: 'dangling_cid',
      note: 'routine If testing something removed' },

    // A Tell Someone step's speaker or group (migration 3071). It lived inside
    // params, where nothing here could see it: removing the siren warned about
    // nothing, and a re-pair left every step pointing at the old cid.
    // ⚠ NEVER target_cid: an offline target skips the whole step, and an
    // unplugged speaker must not skip the email (Routine._executeNotify). `keep`
    // rather than `flag` for the same reason — a flagged step is skipped whole.
    // A step whose speaker is gone still sends its other channels.
    // ★ It DRIVES the speaker, so it is a 'controls' edge on the speaker's page.
    { table: 'routine_action', column: 'annunciator_cid',
      keys: ['routine_cid', 'execution_order'],
      owner: 'routine_cid',
      policy: 'keep', accepts: ['endpoint', 'group'],
      on_remap: 'block',
      used_by: { lens: 'controls', kind: 'annunciator', owner: 'routine_cid', enabled_column: 'enabled' },
      note: 'Tell Someone step whose speaker was removed — its other channels still deliver' },

    // A Run Routine step's answer to the routine it calls (migration 3072) — a
    // mode cid when that routine asks WHICH MODE. It lived in params as
    // {"value": …}, where nothing here could see it. `flag`, as target_cid on
    // this table: a step switching into a deleted mode one hop away is the same
    // break. A number or a word names nothing an authority vouches for, so the
    // sweep passes over it.
    // A sound answer (migration 5021) — the routine asks WHICH SOUND — is
    // accepted too. A sound is never deleted while something names it (the
    // Sounds card refuses), so `flag` here is the mode's policy, unexercised
    // by sounds.
    { table: 'routine_action', column: 'answer',
      keys: ['routine_cid', 'execution_order'],
      owner: 'routine_cid',
      policy: 'flag', accepts: ['mode', 'sound'],
      used_by: { shown_by: "the mode editor's Used By — Change mode to" },
      flag_column: 'is_dangling', broken_column: 'dangling_cid',
      note: 'Run Routine step answering with a mode that was removed' },

    // A person a Tell Someone step emails (migration 3073 — a "user:User.…"
    // token inside params before). `delete`: an account removed is one fewer
    // recipient, not a broken step; the step still reaches everyone else it
    // names. A step left addressed to nobody is refused by notifyProblem.
    { table: 'routine_action_audience', column: 'user_cid',
      keys: ['routine_cid', 'execution_order', 'seq'],
      policy: 'delete', accepts: ['user'],
      used_by: { shown_by: "the routine editor — the Tell Someone step's audience" },
      note: 'Tell Someone audience naming an account that was removed' },

    { table: 'routine_action', column: 'target_routine_cid',
      keys: ['routine_cid', 'execution_order'],
      policy: 'flag', accepts: ['routine'],
      used_by: { shown_by: 'behaviors Controls lens — the run_routine chain' },
      flag_column: 'is_dangling', broken_column: 'dangling_cid',
      note: 'action running a removed routine' },

    // A watch source's broken target is the WATCH's problem, so `keys` names the
    // owning watch and the flag lands there. This used to be "keep", on the note
    // that the owning watch was flagged elsewhere — true only for node removal
    // (a hand-written flagDanglingByNode, since removed). Delete a GROUP a
    // watch watches and nothing flagged anything: the watch stayed
    // enabled-looking and its auto-generated name rendered the dead group as a
    // raw cid, because there was nothing left to resolve it to. The routine half of the same deletion WAS caught, by the
    // entry above — the asymmetry is what made it read as "only groups break".
    { table: 'watch_source',   column: 'target_cid', keys: ['watch_cid'],
      owner: 'watch_cid',
      policy: 'flag', accepts: ['endpoint', 'group', 'calc'],
      on_remap: 'block',
      used_by: { shown_by: 'behaviors Watches lens' },
      flag_table: 'watch', flag_column: 'is_dangling', broken_column: 'dangling_cid',
      note: 'watch source aimed at something removed' },

    // A band When's Range. KEPT, not flagged: a deleted Range (or a band taken
    // out of one) leaves that When naming no band, which Watch.watchesNeedingBand
    // reports as `needs_band` — the watch's other Whens still fire, and the fix
    // is one pick in the editor. Flagging would retire the whole watch.
    { table: 'watch_source',   column: 'range_cid', keys: ['watch_cid'],
      policy: 'keep', accepts: ['range'],
      used_by: { shown_by: 'the Range delete confirm — watches that fire on its bands' },
      note: 'band When on a Range that was removed — reported as needs_band' },

    // A Do moment's special date (migration 3069). It was a NAME inside
    // time_spec, which nothing could see — a rename silently stopped the
    // schedule. `flag`: a moment that loses its date must not fall back to
    // every day, so the watch dangles and the engine finds no day to fire on.
    // `owner` names the record a "what uses this date?" answer lists.
    { table: 'watch_source',   column: 'special_date_cid', keys: ['watch_cid'],
      owner: 'watch_cid',
      policy: 'flag', accepts: ['special_date'],
      used_by: { shown_by: "the Scheduling card's Save confirm" },
      flag_table: 'watch', flag_column: 'is_dangling', broken_column: 'dangling_cid',
      note: 'Do moment anchored to a special date that was removed' },

    // An Allow segment's special date. KEPT, the routine_mod argument: a
    // segment whose date is gone qualifies on no day, so the gate NARROWS —
    // the safe direction — and the Save that removed the date named this
    // schedule before it happened.
    { table: 'schedule_allow_segment', column: 'special_date_cid', keys: ['segment_id'],
      owner: 'schedule_allow_cid',
      policy: 'keep', accepts: ['special_date'],
      used_by: { shown_by: "the Scheduling card's Save confirm" },
      note: 'Allow segment on a special date that was removed — it qualifies on no day' },

    // The gating half of the same watch: delete a Mode or a Schedule and every
    // watch that gated on it is pointing at something gone. An OR-set, so which
    // member it was decides everything — see `or_member` above.
    //
    // `keys` is the owning watch alone, because that is the record a flag lands
    // on — same shape as the entry above. `set_keys` is what scopes one OR-set:
    // this watch's rows OF THIS MODIFIER TYPE, so a watch losing its only mode
    // is not saved from flagging by owning an unrelated schedule row.
    //
    // This column is why the leak lasted: it was called `value` and held a JSON
    // array, and auditCidCoverage finds cid columns by NAME (`cid` or `*_cid`,
    // see listCidColumns) — so the boot check built to demand an entry here
    // could not see the column, and an array has no single target to resolve
    // even if it had. Migration 0024 fixed both halves: one cid per row, in a
    // column named `ref_cid`. Keep it a cid. A modifier needing more than a cid
    // to say what it means needs its own storage, not a second shape in here.
    { table: 'watch_mod',      column: 'ref_cid', keys: ['watch_cid'],
      set_keys: ['watch_cid', 'modifier'],
      policy: 'or_member', accepts: ['mode', 'schedule_allow'],
      used_by: { shown_by: 'the watch editor — its modifier rows' },
      flag_table: 'watch', flag_column: 'is_dangling', broken_column: 'dangling_cid',
      note: 'watch gated on a mode or Allow schedule that was removed' },

    // ★★ THE ROUTINE TWIN TAKES THE OPPOSITE POLICY TO ITS SIBLING ABOVE, and
    // that difference is the whole reason these are two tables rather than one
    // widened one — a single entry cannot say `or_member` for a watch and `keep`
    // for a routine.
    //
    // `or_member` is unavailable here and would be wrong if it were. Unavailable:
    // its last-member branch resolves to `flag`, and flag needs a flag_table
    // column to write — `routine` has no is_dangling and inventing one would be
    // a whole machine (set it, derive it, clear it, load around it) for one case.
    // Wrong: the reason the watch's last member is flagged is that an empty
    // modifier set reads as no modifier at all and would WIDEN the watch to every
    // mode. Nothing widens here, because nothing is deleted — the row stays,
    // pointing at a schedule that is gone.
    //
    // ⚠ THIS `keep` IS VERIFIED, NOT A CLAIM TO CHECK LATER. ScheduleAllow
    // .isActive loads the schedule's segments and answers false when there are
    // none, and Routine._allowsNow requires an active Allow to proceed — so a
    // deleted schedule leaves the routine refusing to run on its own, which is
    // the safe direction. Same argument, same shape, as service_interlock
    // .target_cid above. A hand-run still works, which is how the user gets the
    // routine to fire while re-pointing it.
    //
    // The delete dialog is what keeps this from being a surprise:
    // SCHEDULE_ALLOW_DELETE's probe asks BOTH tables, so deleting a schedule
    // three routines depend on says so before it happens.
    { table: 'routine_mod',    column: 'ref_cid', keys: ['routine_cid'],
      policy: 'keep', accepts: ['schedule_allow'],
      used_by: { shown_by: 'the routine editor — its Allow schedule card' },
      note: 'routine gated on an Allow schedule that was removed — the gate closes, ' +
            'the routine stops running on its own, and a hand-run still works' },

    // A link's answer to the routine it runs (migration 3072) — a watch's
    // When, a Do time-frame or a mode answering "which mode?". `null_out`, not
    // `flag`: a link has no flag of its own, and a cleared answer is visibly
    // unanswered in its editor and reported as skipped when it runs. `owner` is
    // the When or the mode; Mode.usedBy names the watch a When belongs to.
    // …or a sound (migration 5021), never removed while named — see above.
    { table: 'action',         column: 'answer',
      keys: ['owner_cid', 'action_cid', 'on_event'],
      owner: 'owner_cid',
      policy: 'null_out', accepts: ['mode', 'sound'],
      used_by: { shown_by: "the mode editor's Used By — Change mode to" },
      note: 'link answering with a mode that was removed — now unanswered' },

    // ---- already owned by another record: nothing for the sweep to do -----
    // Every one of these is the record's own identity, a column owned by its
    // parent, or a note about something already gone — none of them is one
    // record using another, so used_by is false throughout.
    { table: 'routine_action', column: 'dangling_cid',
      policy: 'keep', used_by: false, note: 'records WHAT broke — deliberately outlives its target' },
    { table: 'routine_action', column: 'routine_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its routine' },
    { table: 'routine_condition', column: 'routine_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its routine' },
    { table: 'routine_action_channel', column: 'routine_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its routine' },
    { table: 'routine_action_audience', column: 'routine_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its routine' },
    { table: 'routine_action_arg', column: 'routine_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its routine' },
    // The sound a Play plays (migration 5021) — the one argument whose value
    // is a cid. `keep`: a sound is never deleted while a step names it (the
    // Sounds card refuses and names the routines), and a sound whose FILE is
    // gone keeps its row, so there is nothing for a sweep to repair.
    { table: 'routine_action_arg', column: 'value', where: "name = 'Sound'",
      keys: ['routine_cid', 'execution_order', 'seq'],
      owner: 'routine_cid',
      policy: 'keep', accepts: ['sound'],
      used_by: { shown_by: 'the Sound field of the step that plays it' },
      note: 'a step playing a sound — refused deletion while named' },
    { table: 'watch',          column: 'dangling_cid',
      policy: 'keep', used_by: false, note: 'records WHAT broke — deliberately outlives its target' },
    { table: 'watch_source',   column: 'source_cid',
      policy: 'keep', used_by: false, note: 'identity of the source row itself' },
    { table: 'watch_source',   column: 'watch_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its watch' },
    { table: 'watch_source_field', column: 'source_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its watch source' },
    { table: 'watch_mod',      column: 'watch_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its watch' },
    { table: 'routine_mod',    column: 'routine_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its routine' },
    { table: 'schedule_allow_segment', column: 'schedule_allow_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its Allow schedule' },
    { table: 'action',         column: 'owner_cid',
      policy: 'keep', used_by: false, note: 'owned — deleted with its watch / source' },
    { table: 'action',         column: 'action_cid',
      policy: 'keep', used_by: false, note: 'the routine it runs — deleted with that record' },

    // ---- history: never touched ------------------------------------------
    // Scrubbing a cid out of the log would rewrite what happened. Age these out
    // through retention (Maintenance), not referential integrity.
    // History is what HAPPENED, never what is wired — and the Event Log card
    // already shows it on the service's own page.
    { table: 'event_log',        column: 'target_cid', policy: 'keep', used_by: false, note: 'history' },
    { table: 'telemetry',        column: 'target_cid', policy: 'keep', used_by: false, note: 'history' },
    { table: 'telemetry_rollup', column: 'target_cid', policy: 'keep', used_by: false, note: 'history' },
    { table: 'notification_log', column: 'target_cid', policy: 'keep', used_by: false, note: 'history' },
    { table: 'notification_log', column: 'source_cid', policy: 'keep', used_by: false, note: 'history' },
    // What a removed record was called, so a reference left pointing at it can
    // still name it (managers/RemovedNames.js). It is the record of the removal
    // itself, never wiring.
    { table: 'removed_record',   column: 'cid',        policy: 'keep', used_by: false, note: 'history' },
]);

// ============================================================================
// EXISTENCE CHECK
// ============================================================================

/**
 * Does the record this cid names still exist?
 *
 * The single-row twin of the sweep, reading the same AUTHORITIES. A cid that no
 * authority backs (a mode step, a free-form target) answers true — this reports
 * "known to be gone", never "not recognised".
 *
 * @param {AutoServer} App
 * @param {string}     cid
 * @returns {Promise<boolean>}
 */
export async function cidExists(App, cid) {
    const ref = referenceOf(cid);
    if (!ref) return true;

    const authority = AUTHORITIES[ref.authority];
    const live = authority.where ? ` AND ${authority.where}` : '';
    const row = await App.Database.get(
        `SELECT 1 AS present FROM ${authority.table} WHERE ${authority.column} = ?${live}`,
        [ref.key]
    );
    return !!row;
}

// ============================================================================
// REVERSE LOOKUP — what is using this record right now
// ============================================================================

/**
 * Everything currently pointing AT `cid`, as rows a behavior lens can render.
 *
 * The registry read backwards. Only entries that declare `used_by.lens` come
 * back — the rest either have their own renderer (`used_by.shown_by`) or are not
 * a usage edge at all (`used_by: false`), and both of those are decisions the
 * entry states rather than silences this has to guess at.
 *
 * Values are filtered in JS through referenceOf, exactly as the sweep does and
 * for the same three reasons: a stored cid can be deeper than the record it
 * names (an interlock reads an ATTRIBUTE of a service), the volumes are tiny, and the statements stay plain
 * enough to run unchanged on every database. Doing the depth normalization in
 * SQL would mean a hand-written LIKE per call site, which is the drift this
 * registry exists to prevent.
 *
 * ★ ROWS ARE COLLAPSED BY (kind, owner, subject). Two interlock rules reading
 * the same sensor to guard the same lock are ONE fact about that sensor; listing
 * it twice would be the duplicate-row bug every other behavior listing already
 * has a rule against (groupBySharedParents). A collapsed row is enabled if ANY
 * of the rows behind it is — one disabled rule beside a live one does not make
 * the relationship dormant.
 *
 * ★ ONE CALL ANSWERS FOR MANY SUBJECTS. Every entry here is read with a whole
 * table scan (see above — the depth normalization is done in JS), so asking
 * about a device's eight services costs exactly what asking about one does.
 * Each row therefore names the subject it points at (`target_cid`, the cid as
 * it was passed in), and a caller with one subject can ignore it. The device
 * page's Behaviors card counts these per service AND across the device, which
 * is a per-endpoint round trip only if this function refuses to take a list.
 *
 * @param {AutoServer}      App
 * @param {string|string[]} cid  - the record(s) being used (endpoint cid, or deeper)
 * @returns {Promise<Array<{kind: string, lens: string, owner_cid: string, target_cid: string, enabled: number}>>}
 */
export async function referencesTo(App, cid) {
    // Subjects by the authority key they resolve to, so a row is matched with
    // one map lookup rather than a scan per subject.
    const targets     = new Map();      // "authority\u0000key" → the cid as passed
    const authorities = new Set();      // the authorities among them
    for (const one of [cid].flat()) {
        const target = referenceOf(one);
        if (!target) continue;
        targets.set(`${target.authority}\u0000${target.key}`, one);
        authorities.add(target.authority);
    }
    if (targets.size === 0) return [];

    const collapsed = new Map();

    for (const Reference of CID_REFERENCES) {
        const Shown = Reference.used_by;
        if (!Shown || !Shown.lens) continue;
        if (!Reference.accepts?.some(a => authorities.has(a))) continue;

        const columns = [...new Set([
            Reference.column,
            Shown.owner,
            ...(Shown.enabled_column ? [Shown.enabled_column] : []),
        ])];
        const where = Reference.where ? ` WHERE ${Reference.where}` : '';

        let rows;
        try {
            rows = await App.Database.all(
                `SELECT ${columns.join(', ')} FROM ${Reference.table}${where}`
            );
        } catch (error) {
            // One unreadable table must not blank the whole lens — a page that
            // silently lists nothing is the exact failure this function exists
            // to end.
            log(App, 'ERROR', 'CidReferences',
                `Reverse lookup failed on ${Reference.table}.${Reference.column}`, error);
            continue;
        }

        for (const row of rows) {
            const ref = referenceOf(row[Reference.column]);
            if (!ref) continue;
            const target_cid = targets.get(`${ref.authority}\u0000${ref.key}`);
            if (!target_cid) continue;

            const owner_cid = row[Shown.owner];
            if (!owner_cid) continue;

            const enabled = Shown.enabled_column ? Number(row[Shown.enabled_column] ?? 1) : 1;
            const key     = `${Shown.kind}\u0000${owner_cid}\u0000${target_cid}`;
            const Existing = collapsed.get(key);
            if (Existing) Existing.enabled = (Existing.enabled || enabled) ? 1 : 0;
            else collapsed.set(key, { kind: Shown.kind, lens: Shown.lens, owner_cid, target_cid, enabled });
        }
    }

    return [...collapsed.values()];
}

/**
 * WHAT A DELETE WOULD LEAVE DANGLING — the watches and routines that AIM at
 * this cid, by name, so a confirm dialog can name them back.
 *
 * ★ EXACT OR PREFIX, and the caller must say which. A group cid is globally
 * unique and names a target row exactly; a node cid names nothing directly —
 * everything aims at a cluster or endpoint BELOW it, so the probe has to match
 * the prefix or it reports a clean delete for a device three routines depend
 * on. Two handlers each wrote the pair of queries out, one `=` apart, and a
 * third writing them fresh has a coin-flip chance of picking the wrong one.
 *
 * ⚠ NOT referencesTo, above, which is the registry-driven USAGE LENS
 * behind the Behaviors card — every kind of thing that points at a record,
 * collapsed, with enabled state and no names. This is the narrow question a
 * DELETE asks, and it is narrow deliberately: the dialog distinguishes what
 * merely dangles (a watch, re-pointable) from what the following sweep
 * DESTROYS, which NODE_REMOVE counts separately by walking CID_REFERENCES for
 * the delete/null_out policies. Widening this to the full lens would merge two
 * outcomes the user needs told apart.
 *
 * @param {object}  App
 * @param {string}  cid
 * @param {boolean} [prefix]  match everything below the cid as well as the cid
 * @returns {Promise<{watches: object[], routines: object[]}>}
 */
export async function danglingIfDeleted(App, cid, prefix = false) {
    const match = prefix ? 'LIKE ?' : '= ?';
    const value = prefix ? `${cid}.%` : cid;

    const [watchRows, routineRows] = await Promise.all([
        App.Database.all(
            `SELECT DISTINCT t.watch_cid, t.name
             FROM watch t
             JOIN watch_source ts ON ts.watch_cid = t.watch_cid
             WHERE ts.target_cid ${match}`, [value]),
        App.Database.all(
            `SELECT DISTINCT r.routine_cid, r.name
             FROM routine r
             JOIN routine_action ra ON ra.routine_cid = r.routine_cid
             WHERE ra.target_cid ${match} OR ra.annunciator_cid ${match}`, [value, value]),
    ]);

    return {
        watches:  watchRows.map(r   => ({ watch_cid:   r.watch_cid,   name: r.name })),
        routines: routineRows.map(r => ({ routine_cid: r.routine_cid, name: r.name })),
    };
}

/**
 * Does anything stored point at ANY record of this authority — any mode, say,
 * rather than one given mode? The registry read backwards, like referencesTo,
 * but only asking whether, so it stops at the first hit.
 *
 * Every column whose `accepts` names the authority is read, usage edge or not
 * (a watch's mode modifier is `shown_by`, not a lens). A dangling row counts:
 * it is still something built around that kind of record, and re-pointing it
 * needs the picker for it.
 *
 * ⚠ An unreadable table answers TRUE. The one caller hides a whole surface on
 * false, and hiding what is in use is the direction that does harm.
 *
 * @param {AutoServer} App
 * @param {string}     authority - a key of AUTHORITIES ('mode', 'range', …)
 * @returns {Promise<boolean>}
 */
export async function anyReferenceTo(App, authority) {
    for (const Reference of CID_REFERENCES) {
        if (!Reference.accepts?.includes(authority)) continue;
        const where = Reference.where ? ` AND ${Reference.where}` : '';
        try {
            const rows = await App.Database.all(
                `SELECT ${Reference.column} AS cid FROM ${Reference.table}
                 WHERE ${Reference.column} IS NOT NULL${where}`
            );
            if (rows.some(row => referenceOf(row.cid)?.authority === authority)) return true;
        } catch (error) {
            log(App, 'ERROR', 'CidReferences',
                `Reference check failed on ${Reference.table}.${Reference.column}`, error);
            return true;
        }
    }
    return false;
}

/**
 * Who uses these records: for every registry column that accepts their kind
 * and declares an `owner`, the owning record of each row naming one of them —
 * what a confirm lists before something is removed. `table` is the column the
 * row came from, so a caller can say HOW each owner uses the record.
 *
 * @param {AutoServer}      App
 * @param {string|string[]} cids
 * @returns {Promise<{target_cid: string, owner_cid: string, table: string}[]>}
 */
export async function ownersReferencing(App, cids) {
    const wanted = new Map();   // "authority\u0000key" → the cid as passed
    for (const one of [cids].flat()) {
        const target = referenceOf(one);
        if (target) wanted.set(`${target.authority}\u0000${target.key}`, one);
    }
    if (wanted.size === 0) return [];
    const authorities = new Set([...wanted.keys()].map(k => k.split('\u0000')[0]));

    const out = [];
    for (const Reference of CID_REFERENCES) {
        if (!Reference.owner || !Reference.accepts?.some(a => authorities.has(a))) continue;
        const where = Reference.where ? ` AND ${Reference.where}` : '';
        const rows = await App.Database.all(
            `SELECT ${Reference.column} AS cid, ${Reference.owner} AS owner_cid FROM ${Reference.table}
             WHERE ${Reference.column} IS NOT NULL${where}`
        );
        for (const row of rows) {
            const ref    = referenceOf(row.cid);
            const target = ref && wanted.get(`${ref.authority}\u0000${ref.key}`);
            if (target && row.owner_cid) out.push({ target_cid: target, owner_cid: row.owner_cid, table: Reference.table });
        }
    }
    return out;
}

/**
 * Re-derive ONE watch's dangling flag from what is currently stored for it.
 *
 * A watch dangles when anything it names no longer exists — either a SOURCE
 * (what it watches) or a MODIFIER (what gates it: a mode, a schedule). Both
 * halves belong here: this function runs last in the sweep and is the only
 * thing allowed to CLEAR, so a half that it does not read is a half whose flag
 * it silently wipes moments after the registry sets it. That is exactly what
 * would have happened to a deleted mode, whose cid the registry now flags.
 *
 * This is the single definition of dangling, shared by the write path
 * (insertSources, so CREATE and UPDATE both derive) and the sweep (so a watch
 * heals without anyone having to save it). It reads back from the database
 * rather than taking arguments, so it always answers about what is STORED.
 *
 * ★ This CLEARS as well as sets, which the `flag` policy deliberately does not.
 * That policy is set-only for a good reason — it used to double as "target
 * offline", so an unrelated recovery could wipe a genuine flag. Since migration
 * 0015 the column means exactly one thing, "the target is GONE", and it is
 * derived from the full source list rather than from the single cid that happened
 * to be recorded in dangling_cid. Both of those are what make clearing safe now:
 * there is one meaning to re-derive, and re-deriving considers every source, so a
 * second still-broken source cannot be lost by healing the first.
 *
 * Without a clear path the flag was a one-way ratchet: nothing anywhere reset it,
 * and `routine/Watch.js` loads only `is_dangling = 0` — so a watch flagged once,
 * rightly or wrongly, was retired from the engine permanently.
 *
 * @param {AutoServer} App
 * @param {string}     watch_cid
 * @param {object}     [db] - transaction to write inside, defaults to App.Database
 * @returns {Promise<boolean>} whether the stored flag CHANGED
 */
export async function deriveWatchDangling(App, watch_cid, db = App.Database) {
    const [current, sources, mods] = await Promise.all([
        db.get(`SELECT is_dangling, dangling_cid FROM watch WHERE watch_cid = ?`, [watch_cid]),
        db.all(`SELECT target_cid, special_date_cid FROM watch_source WHERE watch_cid = ?`, [watch_cid]),
        db.all(`SELECT ref_cid FROM watch_mod WHERE watch_cid = ?`, [watch_cid]),
    ]);
    if (!current) return false;

    // Every modifier row holds one bare cid — that is what the column is named
    // for. A value naming nothing an authority vouches for (the literal `[]`
    // 0024 left in place for an empty mode list, say) answers "exists" in
    // cidExists and cannot flag a working watch.
    const referenced = [
        ...sources.flatMap(source => [source.target_cid, source.special_date_cid]),
        ...mods.map(mod => mod.ref_cid),
    ];

    let dangling_cid = null;
    for (const cid of referenced) {
        if (!cid) continue;
        if (!await cidExists(App, cid)) { dangling_cid = cid; break; }
    }

    const is_dangling = dangling_cid ? 1 : 0;
    if (current.is_dangling === is_dangling && (current.dangling_cid ?? null) === dangling_cid) {
        return false;
    }

    await db.run(
        `UPDATE watch SET is_dangling = ?, dangling_cid = ? WHERE watch_cid = ?`,
        [is_dangling, dangling_cid, watch_cid]
    );
    // WARN on a CLEAR: the flag was wrong, and something set it that should not
    // have. Silence is what let a retired watch look like a configuration choice.
    log(App, is_dangling ? 'INFO' : 'WARN', 'CidReferences',
        is_dangling
            ? `Watch ${watch_cid} dangles — names ${dangling_cid}, which no longer exists`
            : `Watch ${watch_cid} no longer dangles (was ${current.dangling_cid}) — flag cleared`);
    return true;
}

/**
 * Re-derive the dangling flag for EVERY watch. Part of the sweep, so a watch
 * whose target came back — or was never really gone — recovers on its own.
 *
 * @param {AutoServer} App
 * @returns {Promise<number>} how many watches changed
 */
async function _deriveAllWatchDangling(App) {
    const rows = await App.Database.all(`SELECT watch_cid FROM watch`);
    let changed = 0;
    for (const row of rows) {
        if (await deriveWatchDangling(App, row.watch_cid)) changed++;
    }
    return changed;
}

// ============================================================================
// SWEEP
// ============================================================================

/**
 * Walk the registry and repair every row whose cid no longer resolves.
 *
 * Idempotent and safe to run at any time: it asks only "does the target still
 * exist", so running it twice changes nothing the first run did not, and it
 * heals debris left by crashes and by versions that predate this registry.
 *
 * @param {AutoServer} App
 * @param {object}     [options]
 * @param {string[]}   [options.tables] - restrict to these tables
 * @param {string}     [options.reason] - what triggered the sweep (logged)
 * @returns {Promise<Map<string, number>>} table → rows repaired
 */
export async function sweepCidReferences(App, { tables = null, reason = 'sweep' } = {}) {
    const summary = new Map();

    for (const Reference of CID_REFERENCES) {
        if (Reference.policy === 'keep') continue;
        if (tables && !tables.includes(Reference.table)) continue;

        try {
            const repaired = await _repairReference(App, Reference);
            if (repaired > 0) {
                summary.set(Reference.table, (summary.get(Reference.table) ?? 0) + repaired);
            }
        } catch (error) {
            log(App, 'ERROR', 'CidReferences',
                `Sweep failed on ${Reference.table}.${Reference.column}`, error);
        }
    }

    // AFTER the registry walk, so it derives from the repaired state: a sweep that
    // just deleted the last member of a group has changed the answer for any watch
    // watching it. Not part of CID_REFERENCES because it is not a per-column
    // orphan repair — it re-derives one record's flag from a whole child table, and
    // it is the only entry allowed to CLEAR (see deriveWatchDangling).
    if (!tables || tables.includes('watch')) {
        try {
            const changed = await _deriveAllWatchDangling(App);
            if (changed > 0) summary.set('watch', (summary.get('watch') ?? 0) + changed);
        } catch (error) {
            log(App, 'ERROR', 'CidReferences', 'Sweep failed re-deriving watch dangling flags', error);
        }
    }

    if (summary.size > 0) {
        const detail = [...summary].map(([table, n]) => `${table} -${n}`).join(', ');
        log(App, 'INFO', 'CidReferences', `Repaired orphaned references (${reason}): ${detail}`);
        await refreshMemory(App, summary.keys());

        // A repaired row points somewhere new — or nowhere — and auto-generated
        // names describe exactly that. Rebuilding them here is what stops a watch
        // from keeping a name that quotes a record the sweep just declared gone.
        //
        // Through sweepSoon rather than refreshAll: this runs during a node
        // rebuild too, and that is mid-sync, when the index a name comes from is
        // half-filled. The debounce is also the one place that waits for it.
        App.AutoName?.sweepSoon();
    }

    return summary;
}

/**
 * Sweep if this command deleted something other records could be pointing at.
 *
 * Called from the one place every command passes through, for the same reason
 * the name hook lives there: a delete command added later cannot forget.
 *
 * ⚠ A PROBE IS NOT A DELETE. Every command in SWEEP_AFTER answers `force:false`
 * by reporting what a delete WOULD cost and returning without touching a row —
 * so the confirm dialog the user is still reading was costing a full registry
 * sweep, one scan per entry, for a question whose answer is always "nothing was
 * orphaned". It is charged again on the real delete a tap later, and paid in
 * full when the user cancels.
 *
 * `params.force` is read here rather than in the router because this function
 * already owns the question "did this command destroy anything", and force is
 * the wire-level probe/commit switch all six handlers share (`params.force ??
 * true`) — the same convention useDeleteConfirm drives every one of them with.
 *
 * @param {AutoServer} App
 * @param {string}     command
 * @param {object}     [params]  the command's params; force:false means a probe
 */
export async function sweepAfterCommand(App, command, params = null) {
    if (!SWEEP_AFTER.has(command)) return;
    if (params?.force === false) return;
    try {
        await sweepCidReferences(App, { reason: command });
    } catch (error) {
        log(App, 'ERROR', 'CidReferences', `Sweep after ${command} failed`, error);
    }
}

/**
 * Repair one registry entry. Candidate values are filtered in JS rather than
 * joined in SQL — a cluster cid has to be shortened to its endpoint before it
 * can be compared, the volumes here are tiny, and it keeps the statements plain
 * enough to run unchanged on every database.
 */
async function _repairReference(App, Reference) {
    const columns = [...new Set([
        ...(Reference.keys ?? []),
        ...(Reference.set_keys ?? []),
        Reference.column,
    ])];
    const where   = Reference.where ? ` WHERE ${Reference.where}` : '';

    const rows = await App.Database.all(
        `SELECT ${columns.join(', ')} FROM ${Reference.table}${where}`
    );
    if (rows.length === 0) return 0;

    // Bucket the values this column owns by the authority that can vouch for them.
    const Candidates  = [];
    const keysByAuthority = new Map();

    for (const row of rows) {
        const value = row[Reference.column];
        if (value == null) continue;

        const ref = referenceOf(value);
        if (!ref || !Reference.accepts.includes(ref.authority)) continue;

        Candidates.push({ row, ...ref });
        if (!keysByAuthority.has(ref.authority)) keysByAuthority.set(ref.authority, new Set());
        keysByAuthority.get(ref.authority).add(ref.key);
    }
    if (Candidates.length === 0) return 0;

    // Ask each authority what still exists. An empty authority table means we
    // cannot tell — treat every key it governs as present rather than purge on
    // a database that is mid-restore or a protocol that never came up — unless
    // the removed-records ledger says that exact record was removed (see the
    // safety rule in the header).
    const Live = new Map();
    for (const authority of keysByAuthority.keys()) {
        const source = AUTHORITIES[authority];
        const live = source.where ? ` WHERE ${source.where}` : '';
        const all = await App.Database.all(
            `SELECT ${source.column} AS existing_key FROM ${source.table}${live}`
        );
        Live.set(authority, all.length === 0 ? null : new Set(all.map(r => r.existing_key)));
    }

    let repaired = 0;
    for (const Candidate of Candidates) {
        const existing = Live.get(Candidate.authority);
        const gone = existing === null
            ? !!App.RemovedNames?.get(Candidate.key)
            : !existing.has(Candidate.key);
        if (!gone) continue;
        repaired += await _applyPolicy(App, Reference, Candidate.row);
    }
    return repaired;
}

/** Delete the row, clear the pointer, or flag it broken — per the entry's policy. */
async function _applyPolicy(App, Reference, row) {
    const where     = Reference.keys.map(key => `${key} = ?`).join(' AND ');
    const keyParams = Reference.keys.map(key => row[key]);

    let sql;
    let params = keyParams;
    let verb;

    // One member of an OR-set: drop it while siblings survive, flag once it is
    // the last one standing. Resolved to a concrete policy here so the branches
    // below stay the plain three.
    let policy = Reference.policy;
    if (policy === 'or_member') {
        const scopeWhere  = Reference.set_keys.map(key => `${key} = ?`).join(' AND ');
        const scopeParams = Reference.set_keys.map(key => row[key]);
        const remaining   = await App.Database.get(
            `SELECT COUNT(*) AS members FROM ${Reference.table} WHERE ${scopeWhere}`,
            scopeParams
        );

        if (Number(remaining?.members ?? 0) > 1) {
            const result = await App.Database.run(
                `DELETE FROM ${Reference.table}
                  WHERE ${scopeWhere} AND ${Reference.column} = ?`,
                [...scopeParams, row[Reference.column]]
            );
            const changes = result?.changes ?? 0;
            if (changes > 0) {
                log(App, 'WARN', 'CidReferences',
                    `Removed ${Reference.note} — ${Reference.table}.${Reference.column} = ` +
                    `${row[Reference.column]} (siblings remain, so the record still runs)`);
            }
            return changes;
        }

        policy = 'flag';   // the last member — losing it would widen the record
    }

    switch (policy) {
        case 'delete':
            sql  = `DELETE FROM ${Reference.table} WHERE ${where}`;
            verb = 'Removed';
            break;

        case 'null_out':
            sql  = `UPDATE ${Reference.table} SET ${Reference.column} = NULL WHERE ${where}`;
            verb = 'Cleared';
            break;

        case 'flag': {
            // The flag may live on the record that owns the row (flag_table), so
            // `keys` are read from the row we found but applied to that table.
            // Only flag a row that isn't already flagged, so the count reports
            // what actually changed and a repeat sweep stays a true no-op.
            const table = Reference.flag_table ?? Reference.table;
            sql = `UPDATE ${table}
                      SET ${Reference.flag_column} = 1, ${Reference.broken_column} = ?
                    WHERE ${where} AND ${Reference.flag_column} = 0`;
            params = [row[Reference.column], ...keyParams];
            verb   = 'Flagged broken';
            break;
        }

        default:
            return 0;
    }

    const result  = await App.Database.run(sql, params);
    const changes = result?.changes ?? 0;
    if (changes === 0) return 0;

    // WARN, not INFO: every row repaired here is a row something else should
    // have cleaned up. Silence is what let this go unnoticed the first time.
    log(App, 'WARN', 'CidReferences',
        `${verb} ${Reference.note} — ${Reference.table}.${Reference.column} = ${row[Reference.column]}`);

    return changes;
}

// ============================================================================
// MEMORY MIRRORS — which in-memory index is read from which table
// ============================================================================
// Several engines read a registry table into memory once, at startup. A sweep
// that deletes rows and a re-pair that rewrites them onto new cids both change
// the table underneath, and each such index has to be read again or it goes on
// answering for the old rows: a group commanding a member that is gone, a
// re-paired lock with no interlock in force.
//
// ★★ THE ONE LIST, for both callers. The sweep and RemapService each kept their
// own, and they had already drifted — the sweep reloaded interlocks and the
// re-pair did not, so a re-paired lock was unguarded until a restart; neither
// reloaded `service_settings`, so a re-paired light stopped following its curve.
// A new index on a registry table is added HERE, or it is wrong after both.
//
// In ORDER: Range works out what each member inherits from the groups in
// memory, and a kit's calculated attributes from its members and the calc map.
// Each entry runs on its own, so one failing reload cannot leave the interlocks
// unloaded behind it.
const _MEMORY_MIRRORS = [
    { name: 'groups',      tables: ['cluster_group_member'],
      reload: App => App.Group?.loadGroups() },
    { name: 'kits',        tables: ['kit', 'kit_member'],
      reload: App => App.Kit?.loadKits() },
    { name: 'calculated',  tables: ['calc_reading', 'calc_input'],
      reload: App => App.Calc?.reload() },
    // A group's Range is worn by its members, and a calculated reading's band
    // follows its inputs: either changing is a Range change too.
    { name: 'ranges',      tables: ['range_attach', 'range_band', 'cluster_group_member',
                                    'calc_reading', 'calc_input'],
      reload: App => App.Range?.reload() },
    // A kit that lost a member keeps only the calculated attributes it can still make.
    { name: 'kit calcs',   tables: ['kit', 'kit_member'],
      reload: App => App.Kit?.syncAllCalcs() },
    { name: 'placements',  tables: ['reading_placement'],
      reload: App => App.Placement?.reload() },
    { name: 'interlocks',  tables: ['service_interlock'],
      reload: App => App.Interlocks?.load() },
    // The follower arms only the curves a service follows, so it re-arms from
    // the assignments just read.
    { name: 'service settings', tables: ['service_settings'],
      reload: async App => {
          await App.DeviceService?.loadServiceSettings();
          App.CurveFollower?.reloadAll();
      } },
    { name: 'timers',      tables: ['timer'],
      reload: App => App.Timer?.reload() },
];

const _DEVICE_FACING = ['device', 'device_service', 'cluster_group_member', 'kit_member', 'user_favorites',
                        'reading_placement'];

/**
 * Read again every in-memory index whose table changed underneath it.
 *
 * @param {AutoServer}        App
 * @param {Iterable<string>}  tables - the tables a sweep repaired or a re-pair rewrote
 */
export async function refreshMemory(App, tables) {
    const touched = new Set(tables);
    for (const Mirror of _MEMORY_MIRRORS) {
        if (!Mirror.tables.some(table => touched.has(table))) continue;
        try {
            await Mirror.reload(App);
        } catch (error) {
            log(App, 'ERROR', 'CidReferences', `Failed to reload ${Mirror.name} after their rows changed`, error);
        }
    }
    if (_DEVICE_FACING.some(table => touched.has(table))) {
        App.broadcastEvent?.(EVENTS.DEVICE_LIST_CHANGED, {});
    }
}

// ============================================================================
// COVERAGE AUDIT
// ============================================================================

/**
 * Warn about cid columns the schema has and the registry does not.
 *
 * This is what keeps the fix from decaying: adding a cid column and forgetting
 * to declare it is exactly how the group-member leak happened, and it is
 * invisible until a routine fails months later. Now it says so at boot.
 *
 * A column named "<table>_cid" is that table's own identity, not a reference,
 * so it is exempt unless the registry declares it anyway (an explicit entry
 * always wins — action.action_cid looks like an identity but is a reference).
 *
 * @param {AutoServer} App
 * @param {object}     [db] - database handle (defaults to App.Database)
 * @returns {Promise<string[]>} undeclared "table.column" names
 */
/**
 * The registry's own shape, checked: does every entry say where its reference
 * shows, and can every entry that claims a lens actually match anything?
 *
 * Split out of auditCidCoverage so the boot log and the test suite read the same
 * rule rather than each spelling it out. auditCidCoverage needs a live database
 * to enumerate columns; this needs nothing but the registry.
 *
 * @returns {{unshown: string[], unusable: string[]}}
 *   unshown  — no used_by at all. `false` is a fine answer; silence is not, and
 *              silence is how a service ends up driven by something its own page
 *              never mentions.
 *   unusable — declares used_by.lens but no `accepts`, so the reverse lookup can
 *              never match it and the lens shows nothing while looking correct.
 *              `accepts` is easy to omit on a `keep` entry, because the sweep
 *              skips those before it reads the field. The reverse walk does not.
 *   unremapped — can name a service ('endpoint' or 'node' in accepts) but does
 *              not say what a re-pair does to it. Undeclared is TREATED as
 *              'block', so the failure is a refused re-pair, not a silent discard —
 *              but a column nobody classified is a column nobody thought about,
 *              and this is what makes the next one get thought about.
 */
export function auditUsedByDeclarations() {
    const namesAService = Reference =>
        Reference.accepts?.includes('endpoint') || Reference.accepts?.includes('node');

    return {
        unshown: CID_REFERENCES
            .filter(Reference => Reference.used_by === undefined)
            .map(Reference => `${Reference.table}.${Reference.column}`),
        unusable: CID_REFERENCES
            .filter(Reference => Reference.used_by?.lens && !Reference.accepts?.length)
            .map(Reference => `${Reference.table}.${Reference.column}`),
        unremapped: CID_REFERENCES
            .filter(Reference => namesAService(Reference) && Reference.on_remap === undefined)
            .map(Reference => `${Reference.table}.${Reference.column}`),
    };
}

export async function auditCidCoverage(App, db = App.Database) {
    if (typeof db?.listCidColumns !== 'function') return [];

    let columns;
    try {
        columns = await db.listCidColumns();
    } catch (error) {
        log(App, 'WARN', 'CidReferences', 'Could not enumerate cid columns', error);
        return [];
    }

    const declared = new Set(CID_REFERENCES.map(r => `${r.table}.${r.column}`));

    const undeclared = columns
        .filter(({ table, column }) =>
            !declared.has(`${table}.${column}`) &&
            column !== `${table}_cid` &&
            !table.endsWith('_dict'))
        .map(({ table, column }) => `${table}.${column}`);

    const { unshown, unusable, unremapped } = auditUsedByDeclarations();

    if (unremapped.length > 0) {
        log(App, 'WARN', 'CidReferences',
            `${unremapped.length} registry entr(ies) can name a service but do not declare ` +
            `on_remap — a re-pair will treat them as blocking, which is safe but ` +
            `probably not deliberate. Add on_remap: 'block', 'clear' or 'structural' in ` +
            `server/classes/storage/CidReferences.js: ${unremapped.join(', ')}`);
    }

    if (unusable.length > 0) {
        log(App, 'WARN', 'CidReferences',
            `${unusable.length} registry entr(ies) declare used_by.lens but no accepts — ` +
            `the reverse lookup can never match them and the lens will silently show ` +
            `nothing: ${unusable.join(', ')}`);
    }

    if (unshown.length > 0) {
        log(App, 'WARN', 'CidReferences',
            `${unshown.length} registry entr(ies) do not declare used_by — nothing says ` +
            `whether the user ever sees this reference. Add used_by: false, ` +
            `{ shown_by }, or { lens, kind, owner } in ` +
            `server/classes/storage/CidReferences.js: ${unshown.join(', ')}`);
    }

    if (undeclared.length > 0) {
        log(App, 'WARN', 'CidReferences',
            `${undeclared.length} cid column(s) not declared in CID_REFERENCES — nothing ` +
            `cleans them when their target is removed. Add an entry (policy delete, ` +
            `null_out, or keep) in server/classes/storage/CidReferences.js: ${undeclared.join(', ')}`);
    } else {
        log(App, 'INFO', 'CidReferences',
            `Cid reference audit clean — ${columns.length} cid column(s), all accounted for`);
    }

    return undeclared;
}

// ============================================================================
// NO CID INSIDE JSON
// ============================================================================
// A reference inside a JSON blob is invisible to everything in this file: the
// coverage audit finds cid columns by NAME, and a cid inside a blob has none.
// So nothing warns before its record is removed, nothing flags it after, a
// re-pair does not carry it over, and no "used by" can list it. That leak was
// closed three times, one value at a time — a Change Mode step's mode (2091), a
// schedule's special date (3069), a Tell Someone step's speaker (3071) — so the
// rule is now checked rather than remembered: these columns hold VALUES only. A
// new reference is a column with an entry above. The last known exception, a
// caller's answer to "which mode?" ({"value":"Mode.…"}), became the `answer`
// columns in 3072 — every answer, not only a mode's, so one answer has one home.
//
// Flagged: a key ending in `_cid` holding anything, and a string that names a
// record an authority vouches for. Protocol-shaped strings are NOT tested — a
// message such as "Hi. Door. Open." splits into an endpoint-depth "cid".
//
// The step and link `params` blobs this was written for are gone (3075): a
// step's argument values are rows since 3074, and the same rule holds for
// them — `json: false` reads each value as one string.
const JSON_VALUE_COLUMNS = Object.freeze([
    { table: 'watch_source',       column: 'time_spec', json: true  },
    { table: 'routine_action_arg', column: 'value',     json: false },
]);

function _cidPathsIn(value, path, out) {
    if (Array.isArray(value)) {
        value.forEach(item => _cidPathsIn(item, `${path}[]`, out));
    } else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
            const at = path ? `${path}.${key}` : key;
            if (key.endsWith('_cid') && item != null && item !== '') out.add(at);
            else _cidPathsIn(item, at, out);
        }
    } else if (typeof value === 'string' && !isProtocolCid(value) && referenceOf(value)) {
        out.add(path || '(whole value)');
    }
}

/**
 * Warn about every cid stored inside a JSON_VALUE_COLUMNS blob, by column and
 * key — once per key, not per row.
 *
 * @param {AutoServer} App
 * @param {object}     [db] - database handle (defaults to App.Database)
 * @returns {Promise<string[]>} "table.column → key" for each one found
 */
export async function auditJsonCids(App, db = App.Database) {
    const found = [];
    for (const { table, column, json } of JSON_VALUE_COLUMNS) {
        // ★ WHAT THE REGISTRY ALREADY SEES IS NOT HIDDEN. A step's Sound
        // argument holds a sound's cid (migration 5021) and is declared above,
        // `where` and all — so it is a reference with an entry, which is what
        // this audit asks every cid to become. Read from the registry, so a
        // second declared argument needs no edit here.
        const Declared_ = CID_REFERENCES.filter(R_ => R_.table === table && R_.column === column);
        if (Declared_.some(R_ => !R_.where)) continue;
        const unseen = Declared_.map(R_ => ` AND NOT (${R_.where})`).join('');
        let rows;
        try {
            rows = await db.all(`SELECT ${column} AS blob FROM ${table} WHERE ${column} IS NOT NULL${unseen}`);
        } catch { continue; }   // a table this database has not migrated yet

        const paths = new Set();
        for (const { blob } of rows) {
            let parsed = blob;
            if (json) {
                try { parsed = JSON.parse(blob); } catch { continue; }
            }
            _cidPathsIn(parsed, '', paths);
        }
        for (const path of paths) found.push(`${table}.${column} → ${path}`);
    }

    if (found.length > 0) {
        log(App, 'WARN', 'CidReferences',
            `${found.length} cid(s) stored inside JSON, where nothing can see them — move each ` +
            `into a column of its own with a CID_REFERENCES entry: ${found.join('; ')}`);
    } else {
        log(App, 'INFO', 'CidReferences',
            `JSON cid audit clean — ${JSON_VALUE_COLUMNS.length} value column(s) hold values only`);
    }
    return found;
}
