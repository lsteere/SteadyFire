// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DISABLEABLE REGISTRY
// ============================================================================
// Everything a user can switch off, declared once.
//
// Eleven things carry a disable, spread across eleven tables and four editors,
// and until now each was known only to the code that reads it: Watch.js knew
// `watch.enabled` because it filtered on it, Routine.js knew
// `routine_action.enabled` because it skipped on it, and nothing anywhere knew
// the list. That is survivable while every reader owns its own table. It stops
// being survivable the moment something has to answer a question about ALL of
// them — "what has the user switched off?" — which is exactly what the System
// Monitor's disabled inventory asks.
//
// The alternative to this file is a hardcoded table list inside the Monitor,
// which is the same per-feature list CID_REFERENCES exists to abolish, invented
// a second time for a second purpose. So:
//
//   DISABLEABLE          every column in the schema that stores a user's
//                        "switched off", and what it means when it is 0
//   listDisabled         the switched-off things, each tagged with the function
//                        and level that head its group in the Monitor, and with
//                        the children its switch silenced
//   nestDisabled         the pure rule folding those rows into parent → children
//   classifyWatches      watch_cid → Watch or Schedule, shared with the BROKEN
//                        inventory so the two cannot file the same record
//                        under different headings
//   auditDisableCoverage boot check — warns about any `enabled` column the
//                        schema has and this registry does not, so the next
//                        such column cannot go uncounted unnoticed
//
// This registry supplies ONE of the System Monitor's three sections. Inventory.js
// composes it with the other two (offline devices, broken records) and derives
// every count from the rows themselves.
//
// ─── What is IN, and what is deliberately out ───────────────────────────────
//
// "Disabled" here means ONE thing: the user deliberately switched this off.
// The column name carries that classification after migration 0028 — `enabled`
// is a user's switch and appears here; `is_active` is anything else and never
// does. That is why this registry needs no "does it count?" flag.
//
// Deliberately absent, and none of it an oversight:
//   notification_pref.is_active
//       a per-user setting on one screen the user owns. A checkbox you unticked
//       on your own notification grid is not one you forget — and being
//       forgettable is the whole value of an inventory.
//       (Its twin `notification_channel.is_active` was listed here until 2043,
//       when the table went: it stored a second copy of user_account.email and
//       an on/off no UI ever set to 0.)
//   mode.is_active
//       not a disable at all. It is WHICH MODE IS SELECTED, and counting it
//       would report every unselected mode as switched off.
//   config.json switches (matter/yolink/telemetry/sync/update_check)
//       configuration, not authored records — and already surfaced as
//       `subsystem.not_configured` in the System Monitor's own status strip.
//       A second reading of the same fact could only disagree with the first.
//
// ─── Grouping: FUNCTION and LEVEL ───────────────────────────────────────────
//
// The Monitor groups by function (Watch, Schedule, Routine, Alert, Mode,
// Device) and level (the editor section the switch lives in — When, Time-Frame,
// Run, Actions, Mode, Allow). Both are named in the PRODUCT's words, not the
// schema's, because the list is read by whoever has to go fix it: "Watch → When"
// is a place they can picture, `watch_source` is not. The client maps these keys
// to its own i18n strings.
//
// ⚠⚠ NO TABLE HERE MAPS CLEANLY TO ONE GROUP, and every attempt to pretend
// otherwise has produced the same bug. Three separate things are going on:
//
//   1. WATCH vs SCHEDULE. `watch`, `watch_source`, `watch_mod` and `action` all
//      hold BOTH. A record whose sources all fire on the clock is a Schedule —
//      a different page, a different button, a different word — and the rule
//      that decides lives in shared/WatchKind.js. It depends on a record's
//      SOURCES, so no single row can answer it; that is what _buildContext is
//      for. Hardcode FUNCTION.WATCH on these tables and every schedule in the
//      system files itself under Watch.
//   2. `action` IS POLYMORPHIC. One table holds a watch's Run list, a watch
//      SOURCE's per-row Run override, and a mode's On Select / On Deselect
//      list; the owner cid's prefix and `on_event` tell them apart.
//   3. `watch_mod` holds TWO MODIFIER KINDS — the mode modifier and the
//      Allow-schedule modifier. Calling an Allow schedule a "Mode" is the same
//      error as (1), one level down.
//
// Which is why `function` and `level` are functions of (row, ctx), not
// constants: on these tables a constant is always a guess.
//
// ─── The counting rule, and why nothing is hidden any more ──────────────────
//
// Count only the HIGHEST-LEVEL disabled thing: a disabled watch with three
// disabled When rows is ONE item, not four. Without this the numbers balloon
// with rows the user cannot act on separately from here.
//
// ⚠ That rule used to be enforced by DROPPING the children, and that was the
// wrong half of the trade. The count was right and the list was a lie: switch
// off a bridge and its three bridged children go quiet with nothing anywhere set
// to 0, so the Monitor named the bridge and said nothing about the lamps; switch
// off a watch whose When row you had already switched off and the When row
// vanished, to be rediscovered weeks later when re-enabling the watch didn't
// bring it back. Both are the same mistake — an inventory that reports SWITCHES
// when the question being asked is WHAT IS OFF, AND WHY.
//
// So children are NESTED, not dropped (nestDisabled), and the count is simply
// the top-level rows. Two kinds hang there and they must stay distinguishable:
//
//   own_switch true    the user threw this switch too. Re-enabling the parent
//                      will NOT restore it — every level in this file is an
//                      independent flag, never a fan-out.
//   own_switch false   silenced BY the parent, recorded nowhere, derived from
//                      the same OR that DeviceService.isMuted gates on. Comes
//                      back the moment the parent does.
//
// `parent_cids` on an entry says which cids can be that parent; `label_join` is
// what is left of the old parent_join, and now only fetches a name.
// ============================================================================

import { log, cidName, customName } from '../../../shared/Utils.js';
import { ENTITY, nodeCidOf, parseId } from '../../../shared/cid.js';
import { isScheduleSql } from '../../../shared/WatchKind.js';
import { inheritResponse, DEFAULT_RESPONSE } from '../../../shared/Severity.js';

// ============================================================================
// FUNCTION + LEVEL VOCABULARY
// ============================================================================
// Stable keys on the wire; the client owns the words. Kept here so a typo is a
// missing translation rather than a silently mis-filed group.

export const FUNCTION = Object.freeze({
    WATCH:    'watch',
    // ★ A Do Schedule is NOT a Watch, however much the `watch` table says
    // otherwise. They share storage; the user has never seen them share a page,
    // a button or a name. Filing one under the other is the single most
    // repeated mistake in this area — see shared/WatchKind.js, which owns the
    // rule that tells them apart, and which every entry below asks rather than
    // guessing.
    SCHEDULE: 'schedule',
    ROUTINE:  'routine',
    MODE:     'mode',
    DEVICE:   'device',
    // Curves cannot be DISABLED (no `enabled` column, no registry entry) — this
    // entry exists for the Broken inventory only, which files a curve whose
    // points cannot be placed on the clock.
    CURVE:    'curve',
    // A calculated reading cannot be disabled either. Broken inventory only: one
    // whose input service was deleted reads as no reading from then on.
    CALC:     'calc',
});

export const LEVEL = Object.freeze({
    RECORD:      'record',        // the thing itself
    WHEN:        'when',          // Watch → When
    TIME_FRAME:  'time_frame',    // Schedule → Time-Frame (the Do grid's rows)
    RUN:         'run',           // Watch / Schedule → Run
    MODE:        'mode',          // the mode modifier
    ALLOW:       'allow',         // the Allow-schedule modifier
    ACTIVE_TIMES: 'active_times',  // Schedule → Active times (an Allow's day-groups)
    ACTIONS:     'actions',       // Routine / Alert → Actions
    ON_SELECT:   'on_select',     // Mode → On Select
    ON_DESELECT: 'on_deselect',   // Mode → On Deselect
    SERVICE:     'service',       // Device → one service of a multi-service device
    INTERLOCK:   'interlock',     // Device → a safety interlock guarding one service
});

// ============================================================================
// THE REGISTRY
// ============================================================================
// Each entry:
//   table        the table holding the switch
//   column       the switch (always `enabled` — see the header)
//   id_column    what identifies the row, for the detail list
//   function     FUNCTION key, or (row) => key for polymorphic tables
//   level        LEVEL key, or (row) => key
//   owner_cid    (row) => the cid whose PAGE the user is sent to. Not the row's
//                own id: the agreed deep-link lands on the owner's editor,
//                which is why no sub-row needed a cid of its own.
//   label_sql    SELECT fragment yielding a human name for the detail list
//   self_cid     (row) => the cid naming the row ITSELF, used only once the row
//                is nested. A sub-row displayed on its own is named after the
//                record it belongs to ("Porch Light at Dusk", under the heading
//                "Watch · When"); the same row printed UNDER that record would
//                then repeat its parent's name, so nested it is named after what
//                it actually points at. Omit where the row points at nothing —
//                the client falls back to the level word.
//   label_join   SQL join reaching the owner, for `label_sql` only. It used to
//                carry a `where` that DROPPED the row when its parent was off;
//                that suppression is what nestDisabled replaced.
//   label_names_self
//                `label_sql` names the ROW, not its owner — so nesting keeps it
//                rather than reaching for `self_cid`. True only where the joined
//                table is the row's own other half.
//   parent_cids  (row, ctx) => ancestor cids, NEAREST FIRST. The row nests under
//                the first of them that is itself switched off; with none of
//                them off it stands on its own. An array rather than one cid
//                because a run row's owner may be a watch SOURCE inside a watch,
//                and either can be the one that silenced it.

export const DISABLEABLE = Object.freeze([
    // ── Watch / Schedule ────────────────────────────────────────────────────
    // Every entry in this block resolves its function through ctx.isSchedule,
    // never to a constant. These four tables hold BOTH kinds of record.
    {
        table:     'watch',
        column:    'enabled',
        id_column: 'watch_cid',
        function:  (row, ctx) => ctx.fnForWatch(row.id),
        level:     LEVEL.RECORD,
        owner_cid: row => row.id,
        label_sql: 't.name',
    },
    {
        // A Watch's When row and a Schedule's Time-Frame row are the same table
        // and, to the user, unrelated ideas: one is a device condition, the
        // other a moment on the clock. The level has to follow the kind.
        table:     'watch_source',
        column:    'enabled',
        id_column: 'source_cid',
        function:  (row, ctx) => ctx.fnForWatch(row.owner),
        level:     (row, ctx) => ctx.fnForWatch(row.owner) === FUNCTION.SCHEDULE
            ? LEVEL.TIME_FRAME : LEVEL.WHEN,
        owner_cid: row => row.owner,
        label_sql: 'p.name',
        // Nested, a When row is named after the device it watches; a Time-Frame
        // row watches the clock and has no target_cid, so it falls back to the
        // level word.
        self_cid:  row => row.target_cid,
        extra_sql: 't.target_cid AS target_cid',
        label_join: 'JOIN watch p ON p.watch_cid = t.watch_cid',
        parent_cids: row => [row.owner],
        owner_sql: 't.watch_cid',
    },
    {
        // Modifiers — new in 0029. No id of its own (the table is keyed by
        // watch_cid + modifier + ref_cid), so the referenced cid identifies the
        // row well enough for a list the user only reads.
        //
        // `modifier` carries the level: this table holds BOTH the mode modifier
        // and the Allow-schedule modifier, and calling an Allow schedule a
        // "Mode" is the same class of error as calling a Schedule a Watch.
        table:     'watch_mod',
        column:    'enabled',
        id_column: 'ref_cid',
        function:  (row, ctx) => ctx.fnForWatch(row.owner),
        level:     row => row.modifier === 'schedule_allow' ? LEVEL.ALLOW : LEVEL.MODE,
        owner_cid: row => row.owner,
        label_sql: 'p.name',
        // The modifier IS its referenced record — the mode or the Allow
        // schedule — so nested it names that rather than the watch above it.
        self_cid:  row => row.id,
        extra_sql: 't.modifier AS modifier',
        label_join: 'JOIN watch p ON p.watch_cid = t.watch_cid',
        parent_cids: row => [row.owner],
        owner_sql: 't.watch_cid',
    },

    // ── Allow schedule ──────────────────────────────────────────────────────
    {
        // A day-group inside an Allow schedule (migration 2086). Function is a
        // constant here, unlike everything above it: an Allow schedule is only
        // ever a Schedule. The Watch-vs-Schedule ambiguity is the `watch`
        // table's alone, and this is a different table.
        //
        // ⚠⚠ HOLDING THESE POINTS THE OTHER WAY. Every other entry in this file
        // makes something happen LESS when switched off, and this one makes a
        // gated record fire less too — but it does it by CLOSING the gate, not
        // by lifting it, which is the opposite of what the watch_mod entry
        // directly above does with the same gesture on the same schedule. Hold
        // every segment and isActive() has nothing to match, so every watch and
        // routine pointing here goes quiet. That is why both levels are in this
        // inventory: the row that says a schedule is held is often the only
        // written record of why four unrelated records stopped.
        //
        // ★ ONE EDITOR ROW IS N OF THESE. The day-group is stored one segment
        // per time frame, so the editor writes the flag uniformly across the
        // group and regroups on the flag when reading back. The inventory lists
        // the segments; that is a slight over-count against what the user sees
        // and the honest one, since the segment is what the schedule evaluates.
        //
        // No parent_cids: `schedule_allow` carries no switch of its own — a
        // schedule-level "off" would have to mean both directions at once — so
        // there is no ancestor here that could ever be the one that silenced it.
        table:     'schedule_allow_segment',
        column:    'enabled',
        id_column: 'segment_id',
        function:  FUNCTION.SCHEDULE,
        level:     LEVEL.ACTIVE_TIMES,
        owner_cid: row => row.owner,
        label_sql: 'p.name',
        label_join: 'JOIN schedule_allow p ON p.schedule_allow_cid = t.schedule_allow_cid',
        owner_sql: 't.schedule_allow_cid',
    },

    // ── Routine ─────────────────────────────────────────────────────────────
    {
        table:     'routine',
        column:    'enabled',
        id_column: 'routine_cid',
        function:  FUNCTION.ROUTINE,
        level:     LEVEL.RECORD,
        owner_cid: row => row.id,
        label_sql: 't.name',
    },
    {
        // routine_action has no id column — (routine_cid, execution_order) is
        // its identity. The link lands on the routine either way, so the owner
        // cid is all the detail list needs to be actionable.
        table:     'routine_action',
        column:    'enabled',
        id_column: 'routine_cid',
        function:  FUNCTION.ROUTINE,
        level:     LEVEL.ACTIONS,
        owner_cid: row => row.owner,
        label_sql: 'p.name',
        // Nested, an action is named after what it acts on. A "run another
        // routine" step has no target_cid and names that routine instead.
        self_cid:  row => row.target_cid || row.target_routine_cid,
        extra_sql: 't.target_cid AS target_cid, t.target_routine_cid AS target_routine_cid',
        label_join: 'JOIN routine p ON p.routine_cid = t.routine_cid',
        parent_cids: row => [row.owner],
        owner_sql: 't.routine_cid',
    },
    {
        // A routine's Allow gate, held (migration 2086). The sibling of the
        // watch_mod entry and identical in every respect but two: `modifier`
        // needs no reading because 'schedule_allow' is the only value the table
        // accepts, and the function is a constant because a routine is only ever
        // a routine.
        //
        // ★ 2079 declined this column and said so at length. What it got right
        // still holds — a hand-run ignores the gate, so "let it run tonight" is
        // pressing Run. What it could not foresee is the other question: "stop
        // asking the clock about this one until I say otherwise", which no
        // hand-run expresses because a hand-run only covers the run you are
        // standing there for. Its strongest objection was that this audit would
        // demand an entry for a switch nothing could throw. Something throws it
        // now, so here the entry is.
        table:     'routine_mod',
        column:    'enabled',
        id_column: 'ref_cid',
        function:  FUNCTION.ROUTINE,
        level:     LEVEL.ALLOW,
        owner_cid: row => row.owner,
        label_sql: 'p.name',
        // The row IS the Allow schedule it names, so nested it says that rather
        // than repeating the routine printed above it.
        self_cid:  row => row.id,
        label_join: 'JOIN routine p ON p.routine_cid = t.routine_cid',
        parent_cids: row => [row.owner],
        owner_sql: 't.routine_cid',
    },

    // ── The polymorphic one ─────────────────────────────────────────────────
    {
        // Run lists. Function and level BOTH come from the row: owner prefix
        // says whose list it is, on_event says which list.
        //
        // Mode's On Select / On Deselect rows have carried this column all
        // along; what they lack is any UI to throw it (deferred, phase 2).
        // Declared anyway — the day that UI lands, the inventory already counts
        // it, and until then the group is simply empty.
        table:     'action',
        column:    'enabled',
        id_column: 'action_cid',
        // A run row owned by a watch belongs to whatever KIND that watch is —
        // a Schedule's Run list is a Schedule's, not a Watch's. Only a mode's
        // rows are a fixed function, because a mode is only ever a mode.
        function:  (row, ctx) => _prefixOf(row.owner) === ENTITY.MODE
            ? FUNCTION.MODE
            : ctx.fnForWatch(ctx.watchCidOfOwner(row.owner)),
        level:     row => {
            if (_prefixOf(row.owner) !== ENTITY.MODE) return LEVEL.RUN;
            return row.on_event === 'deselect' ? LEVEL.ON_DESELECT : LEVEL.ON_SELECT;
        },
        owner_cid: row => row.owner,
        label_sql: 'NULL',
        owner_sql: 't.owner_cid',
        extra_sql: 't.on_event AS on_event',
        // A run row IS the routine or alert it runs — that cid is its id.
        self_cid:  row => row.id,
        // Two ancestors, nearest first: the time-frame whose own Run list this
        // is, then the record that holds it. Either can be the switch that
        // silenced this row, and a mode (which has no switch of its own) has
        // neither. ctx resolves a source to its watch — that mapping is already
        // built for the Watch-vs-Schedule question.
        parent_cids: (row, ctx) => _prefixOf(row.owner) === ENTITY.MODE
            ? []
            : [row.owner, ctx.watchCidOfOwner(row.owner)].filter(Boolean),
    },

    // ── Device ──────────────────────────────────────────────────────────────
    {
        table:     'node',
        column:    'enabled',
        id_column: 'node_cid',
        function:  FUNCTION.DEVICE,
        level:     LEVEL.RECORD,
        owner_cid: row => row.id,
        label_sql: 'NULL',
    },
    {
        // A SINGLE service taken out of service (migration 2009). Out of service
        // was node-level only until then, and this registry was written when it
        // was — so a user switching off one service of a four-service device got
        // a device that stopped answering and an inventory that said nothing was
        // switched off.
        //
        // ★ Its node is its parent for NESTING, and emphatically not for the
        // restore. The two flags are INDEPENDENT: a device disable never writes
        // 0 to its services, so re-enabling the device leaves a separately-muted
        // service still muted. That is the whole meaning of the pip the client
        // draws on it — it is the one child in the list that its parent's switch
        // will not bring back.
        //
        // ⚠ THE JOIN HERE IS NOT AN OWNER JOIN, unlike every other entry that has
        // one, and `label_names_self` is what says so. `device_service` IS this
        // row — the settings and the service are one thing split across two
        // tables — so its name is the row's own, and swapping it for a self_cid
        // lookup on nesting throws away the name the USER gave the service in
        // favour of a generic type label, or nothing at all.
        //
        // The join also earns its place by dropping orphans: service_settings is
        // keyed by endpoint_cid and outlives an endpoint that goes away, until
        // the CID_REFERENCES sweep clears it. Listing a setting for a service
        // that no longer exists would print a phantom row.
        table:     'service_settings',
        column:    'enabled',
        id_column: 'endpoint_cid',
        function:  FUNCTION.DEVICE,
        level:     LEVEL.SERVICE,
        owner_cid: row => row.id,
        label_sql: 'p.name',
        label_names_self: true,
        self_cid:  row => row.id,
        label_join: 'JOIN device_service p ON p.endpoint_cid = t.endpoint_cid',
        parent_cids: row => [nodeCidOf(row.id)].filter(Boolean),
    },
    // ── Safety interlock ────────────────────────────────────────────────────
    {
        // ⚠ SWITCHING ONE OFF DISARMS A SAFETY GUARD, which is exactly why it
        // has to appear in this inventory. An interlock that is merely absent
        // and one that a person switched off look identical from the command
        // path — both simply do not refuse — so the only place the difference
        // can be seen is here.
        //
        // The join matches on cid PREFIX because the row holds a cluster_cid and
        // services are keyed by endpoint_cid, one level up. LIKE with || is the
        // portable spelling of that (INSTR is not portable to PostgreSQL), and
        // it drops orphans the same way the service_settings entry does.
        table:     'service_interlock',
        column:    'enabled',
        id_column: 'interlock_cid',
        function:  FUNCTION.DEVICE,
        level:     LEVEL.INTERLOCK,
        owner_sql: 't.cluster_cid',
        owner_cid: row => parseId(row.owner).endpoint_cid,
        label_sql: 'p.name',
        label_join: "JOIN device_service p ON t.cluster_cid LIKE p.endpoint_cid || '.%'",
        parent_cids: row => [nodeCidOf(row.owner)].filter(Boolean),
    },
]);

/**
 * (…cids) => the response the FIRST of them carries, for the level the Monitor
 * tints a disabled row with.
 *
 * ★ Importance alone never creates severity anywhere else in the product — a
 * healthy house is level 0 whatever its devices are worth (see rollup() in
 * shared/Severity.js), and a switched-off device reports no situation at all by
 * design, so severityOf() correctly answers NOMINAL for one. This list asks a
 * different question. Nothing here is WRONG; the color answers HOW MUCH IT
 * MATTERS THAT IT IS OFF, which is exactly what a response says, and it is what
 * lets a switched-off freezer stand out from a switched-off porch lamp in a list
 * where every row is the same kind of true.
 *
 * A device carries its own response. A record carries the loudest of the devices
 * it touches — inheritResponse, the same rule a broken record levels by, because
 * a watch that closes the water main is as loud as the water main.
 *
 * ⚠ Group and kit targets are NOT expanded to their members here. They fall to
 * the default, which is NOTIFY — the noisier answer, which is the right way for
 * this to be wrong.
 */
async function _responseLookup(App) {
    const byCid = new Map();

    try {
        for (const row of await App.Database.all(`SELECT node_cid, importance FROM node`)) {
            byCid.set(row.node_cid, row.importance);
        }
    } catch (error) {
        log(App, 'WARN', 'Disableable', `Could not read device importance: ${error.message}`);
    }

    // One pass per record kind that can touch a device. Anything with no device
    // in reach — an alert, a mode — is simply absent and lands on the default.
    for (const [sql, owner_column] of [
        [`SELECT watch_cid, target_cid FROM watch_source WHERE target_cid IS NOT NULL`, 'watch_cid'],
        [`SELECT routine_cid, target_cid FROM routine_action WHERE target_cid IS NOT NULL`, 'routine_cid'],
    ]) {
        try {
            const touched = new Map();
            for (const row of await App.Database.all(sql)) {
                const response = byCid.get(nodeCidOf(row.target_cid));
                if (!response) continue;
                if (!touched.has(row[owner_column])) touched.set(row[owner_column], []);
                touched.get(row[owner_column]).push(response);
            }
            for (const [owner, responses] of touched) byCid.set(owner, inheritResponse(responses));
        } catch (error) {
            log(App, 'WARN', 'Disableable', `Could not inherit importance: ${error.message}`);
        }
    }

    // Cids in order of preference: a row's own first, then its owner's — a When
    // row has no importance of its own and takes the watch's. An endpoint is not
    // in the map at all and resolves through its node, which is the level the
    // whole device reads at.
    return (...cids) => {
        for (const cid of cids) {
            if (!cid) continue;
            if (byCid.has(cid)) return byCid.get(cid);
            const node_cid = nodeCidOf(cid);
            if (node_cid && byCid.has(node_cid)) return byCid.get(node_cid);
        }
        return DEFAULT_RESPONSE;
    };
}

/**
 * A cid's human name, or null when it does not have one.
 *
 * ★ cidName returns the cid UNCHANGED for anything it cannot resolve — the right
 * answer for scrubbing free text, and the wrong one here, where the result is
 * printed as a name. An endpoint missing from the index (a node whose services
 * have not been rebuilt yet) would put a raw cid on screen, which is the one
 * thing a name may never contain. Null instead, and the client prints the level
 * word: "Service" says less than a name and nothing that is untrue.
 */
async function _nameOrNull(App, cid) {
    if (!cid) return null;
    const name = await cidName(App, cid);
    return name === cid ? null : name;
}

/** The entity prefix of a cid ("Wtch.abc" → "Wtch"), or '' for anything else. */
function _prefixOf(cid) {
    if (typeof cid !== 'string') return '';
    const dot = cid.indexOf('.');
    return dot === -1 ? '' : cid.slice(0, dot);
}

// ============================================================================
// READING THE INVENTORY
// ============================================================================

/**
 * Every switched-off row the registry knows about, tagged with its function and
 * level and with the ancestors it may nest under. FLAT — nestDisabled turns it
 * into the tree; keeping the two apart is what makes the nesting rule testable
 * without a database.
 *
 * One query per entry (ten small ones), because the alternative is a UNION
 * over tables with different shapes and different parent rules — longer, and
 * wrong the first time a tenth table does something the union did not
 * anticipate.
 *
 * @param {object} App
 * @returns {Promise<Array<object>>}
 */
export async function readDisabled(App) {
    const out = [];
    const ctx = await _buildContext(App);
    const responseOf = await _responseLookup(App);

    for (const Entry of DISABLEABLE) {
        const join   = Entry.label_join ?? '';
        const owner  = Entry.owner_sql ?? `t.${Entry.id_column}`;
        const extra  = Entry.extra_sql ? `, ${Entry.extra_sql}` : '';

        let rows;
        try {
            rows = await App.Database.all(
                `SELECT t.${Entry.id_column} AS id,
                        ${owner} AS owner,
                        ${Entry.label_sql} AS label${extra}
                   FROM ${Entry.table} t
                   ${join}
                  WHERE t.${Entry.column} = 0`
            );
        } catch (error) {
            // A registry entry naming a table or column the schema does not have
            // must not take the whole Monitor down with it — the inventory is a
            // reporting surface, not a control path. The audit below is what
            // makes the mistake visible.
            log(App, 'WARN', 'Disableable',
                `Could not read ${Entry.table}.${Entry.column}: ${error.message}`);
            continue;
        }

        for (const row of rows) {
            const owner    = Entry.owner_cid(row);
            const self_cid = Entry.self_cid?.(row) ?? null;
            out.push({
                function: typeof Entry.function === 'function' ? Entry.function(row, ctx) : Entry.function,
                level:    typeof Entry.level    === 'function' ? Entry.level(row, ctx)    : Entry.level,
                id:       row.id,
                owner,
                // ★ A row leaves here NAMED or not at all. `label_sql` can't reach
                // an owner on the polymorphic entries — `action` alone can be owned
                // by a mode, a watch or a watch source, in three different tables —
                // so those declare NULL and are finished here through cidName, the
                // app's one cid→readable chokepoint.
                //
                // Not left to the caller: the Monitor renders `label || owner`, so a
                // half-labelled row doesn't look broken, it quietly prints a raw cid
                // as the record's name. Same failure the offline section already hit,
                // and the standing rule that a name never contains a cid.
                //
                // watchCidOfOwner first, because a watch SOURCE has no name of its
                // own and cidName has no resolver for one. The name a user would
                // recognise is the record it belongs to, and the context already
                // holds that mapping. Every other owner kind passes through it
                // unchanged.
                //
                // customName, not the raw column: a SERVICE names itself now, and
                // its derived name is the bare type ("Contact Sensor"). cidName
                // says the same thing qualified by location and with no marker,
                // which is what an inventory row wants. A record whose name a
                // person did write outranks it, as it always has.
                label:    customName(row.label) ?? await cidName(App, ctx.watchCidOfOwner(owner)),
                // What this row is called once it sits UNDER that name. Resolved
                // here rather than at render time for the same reason as above:
                // the client has no resolver, and an unresolved cid on screen is
                // the failure this file already fixed once. Null where the row
                // points at nothing nameable — the client prints the level word.
                self_label: (Entry.label_names_self ? customName(row.label) : null)
                            ?? await _nameOrNull(App, self_cid),
                // Every row in this loop is a switch a person threw. The derived
                // rows added below are not, and that difference is the only thing
                // a reader of the nested list cannot work out for themselves.
                own_switch: true,
                parents:    Entry.parent_cids?.(row, ctx) ?? [],
                // The response this row's level is read from, on the wire as a
                // FACT the client resolves — the same contract the offline rows
                // already use, so one device cannot read two ways in one list.
                importance: responseOf(row.id, owner),
            });
        }
    }

    out.push(...await _silencedByDevice(App, out, responseOf));

    return out;
}

/**
 * The services a switched-off DEVICE silenced, which no table records.
 *
 * ★ This is the half of "what is out of service" that a registry of switches
 * cannot answer, and the reason the inventory was wrong about aggregators. The
 * mute is an OR — DeviceService.isMuted — and only one arm of it is ever
 * written down. Disable a bridge and its bridged children stop answering with
 * nothing anywhere set to 0; the Monitor listed the bridge alone and left the
 * user to work out why three lamps had gone quiet. cardDevice.jsx already says
 * it in as many words: "the bridge going out of service is exactly what stops
 * them answering."
 *
 * These rows are CONSEQUENCES, not decisions: `own_switch` false, and they hang
 * under the device rather than standing beside it, so the count stays a count of
 * switches thrown. A service that ALSO carries its own switch is already in the
 * list from the registry — it nests under the same device and keeps its
 * own_switch — so it is skipped here rather than listed twice.
 *
 * One level only: the endpoints are read straight off the node, so a bridged
 * child device's services are named individually rather than under a second
 * indent. Every muted service appears exactly once, at one depth.
 */
async function _silencedByDevice(App, rows, responseOf) {
    const nodeCids = rows
        .filter(r => r.function === FUNCTION.DEVICE && r.level === LEVEL.RECORD)
        .map(r => r.id);
    if (nodeCids.length === 0) return [];

    const authored = new Set(rows.filter(r => r.level === LEVEL.SERVICE).map(r => r.id));

    const holes = nodeCids.map(() => '?').join(',');
    let services;
    try {
        // Through `device`, not by matching cid prefixes: a bridged child is a
        // device of its own on the bridge's node, and the join is what makes it
        // one query rather than one per device.
        //
        // ★ The BRIDGE's own services are excluded, and this is not a tidy-up: a
        // bridge device IS the row these children hang under, so listing its
        // service among them says "Tapo Bridge is off because Tapo Bridge is
        // off". Its bridged children are what the switch silenced; the bridge
        // itself is what the user switched. Same reason a device's row is not
        // repeated inside its own children.
        services = await App.Database.all(
            `SELECT ds.endpoint_cid, ds.name, d.node_cid
               FROM device_service ds
               JOIN device d ON d.device_cid = ds.device_cid
              WHERE d.node_cid IN (${holes})
                AND COALESCE(d.is_bridge, 0) = 0
              ORDER BY d.device_cid, ds.sort`,
            nodeCids
        );
    } catch (error) {
        log(App, 'WARN', 'Disableable', `Could not read silenced services: ${error.message}`);
        return [];
    }

    const out = [];
    for (const service of services) {
        if (authored.has(service.endpoint_cid)) continue;
        out.push({
            function:   FUNCTION.DEVICE,
            level:      LEVEL.SERVICE,
            id:         service.endpoint_cid,
            owner:      service.endpoint_cid,
            label:      customName(service.name) ?? await _nameOrNull(App, service.endpoint_cid),
            self_label: customName(service.name) ?? await _nameOrNull(App, service.endpoint_cid),
            own_switch: false,
            parents:    [service.node_cid],
            importance: responseOf(service.node_cid),
        });
    }
    return out;
}

// ============================================================================
// NESTING
// ============================================================================

/**
 * The flat rows folded into one level of parent → children.
 *
 * ⚠ This REPLACED a rule that dropped a row whose parent was also switched off,
 * and the two are not the same trade. Dropping was defended as the counting
 * rule — one decision, one item — but it threw away the answer to the question
 * the list exists to answer: WHY is this off. A When row you switched off inside
 * a watch you later switched off simply vanished, and came back weeks later when
 * you re-enabled the watch and found it still not firing.
 *
 * The counting rule survives intact, because it was only ever about the COUNT:
 * children are not top-level rows, so `list.length` is still one per decision
 * the user can act on from here.
 *
 * ★ Attachment is to the nearest ancestor that is ITSELF switched off, and to
 * that ancestor's own anchor if it turns out to be nested — so nothing ever goes
 * two deep. The list is a reading surface inside an expansion that is already a
 * drill-down, and a third indent buys nothing a second cannot say.
 *
 * ⚠ Which row is top-level is NOT "has no parents", and assuming it was is what
 * this got wrong first: a When row switched off inside a LIVE watch has a parent
 * and is still a top-level decision, and a run row inside it must be able to hang
 * there. So the anchor is resolved by walking the chain per row (memoised), not
 * by partitioning the list up front.
 *
 * PURE — no App, no database. Every rule above is decided from the rows alone,
 * which is what lets the invariants be tested without a schema.
 */
export function nestDisabled(rows) {
    // ⚠ First writer wins, and the order matters: `routine_action` is identified
    // by its ROUTINE's cid (it has no id of its own), so a switched-off action
    // inside a switched-off routine puts two rows under one key. The record is
    // declared before its sub-rows in the registry, so it takes the key — which
    // is the one that can be an anchor.
    const byId = new Map();
    for (const row of rows) if (!byId.has(row.id)) byId.set(row.id, row);

    // The row this one hangs under, or null when it stands on its own. Memoised
    // because a chain is walked once per row and several rows share a chain.
    const anchorOf = new Map();
    function resolve(row, seen = new Set()) {
        if (anchorOf.has(row)) return anchorOf.get(row);
        if (seen.has(row)) return null;             // a cid naming itself; stand alone
        seen.add(row);

        let anchor = null;
        for (const cid of row.parents ?? []) {
            const parent = byId.get(cid);
            if (!parent || parent === row) continue;    // that ancestor is not switched off
            // A nested parent cannot hold children of its own, so its own anchor
            // takes them — this is where the one-level cap is enforced.
            anchor = resolve(parent, seen) ?? parent;
            break;
        }
        anchorOf.set(row, anchor);
        return anchor;
    }

    const nodes   = [];
    const emitted = new Map();
    for (const row of rows) {
        if (resolve(row)) continue;
        const node = { ...row, children: [] };
        emitted.set(row, node);
        nodes.push(node);
    }
    for (const row of rows) {
        const anchor = resolve(row);
        if (!anchor) continue;
        // Nested, a row is named after itself; its parent's name is already on
        // the line above, and printing it twice reads as a duplicate row.
        emitted.get(anchor)?.children.push({ ...row, label: row.self_label ?? null, children: [] });
    }

    // `self_label` has done its job by here and would only be a second name on
    // the wire for the client to choose between.
    return nodes.map(({ self_label, ...row }) => ({
        ...row,
        children: row.children.map(({ self_label: _drop, ...child }) => child),
    }));
}

/**
 * watch_cid → FUNCTION.WATCH or FUNCTION.SCHEDULE, for every watch, in one query.
 *
 * ★ Exported because the BROKEN inventory asks the same question about the same
 * table, and two inventories on one screen disagreeing about whether a record is
 * a Watch or a Schedule is the exact bug this area keeps producing. One query,
 * one answer, both callers.
 *
 * Whether a record is a Watch or a Schedule depends on its SOURCES, not on the
 * row in front of you, so no caller holding a single row can decide it locally.
 * Answering it once, up front, for every watch is both cheaper than asking per
 * row and the only way every caller is guaranteed to agree.
 *
 * @param   {AutoServer} App
 * @returns {Promise<(watch_cid: string) => string>} a FUNCTION key
 */
export async function classifyWatches(App) {
    let scheduleCids = new Set();
    try {
        const rows = await App.Database.all(
            `SELECT w.watch_cid, ${isScheduleSql('w')} AS is_schedule FROM watch w`);
        scheduleCids = new Set(rows.filter(r => Number(r.is_schedule) === 1).map(r => r.watch_cid));
    } catch (error) {
        log(App, 'WARN', 'Disableable', `Could not classify watches: ${error.message}`);
    }

    // A cid that resolves to no watch falls to WATCH — the neutral reading, and
    // the one that matches what the record's own page would show.
    return (watch_cid) =>
        scheduleCids.has(watch_cid) ? FUNCTION.SCHEDULE : FUNCTION.WATCH;
}

/**
 * The facts every entry needs but none can answer alone, resolved in two
 * queries rather than per row.
 *
 * `fnForWatch` is the whole reason this exists. Whether a record is a Watch or
 * a Schedule depends on its SOURCES, not on the row in front of you, so an
 * entry looking at a watch_mod row (or a run row two hops away) cannot decide
 * it locally. Answering it once, up front, for every watch is both cheaper and
 * the only way all four watch-family entries are guaranteed to agree — the
 * disagreement being precisely what filed schedules under Watch.
 */
async function _buildContext(App) {
    const fnForWatch = await classifyWatches(App);

    // source_cid → watch_cid, so a run row owned by a When/Time-Frame row can
    // be traced to the record whose kind decides its function.
    let sourceToWatch = new Map();
    try {
        const rows = await App.Database.all(`SELECT source_cid, watch_cid FROM watch_source`);
        sourceToWatch = new Map(rows.map(r => [r.source_cid, r.watch_cid]));
    } catch (error) {
        log(App, 'WARN', 'Disableable', `Could not map sources to watches: ${error.message}`);
    }

    return {
        fnForWatch,

        // An owner cid is either a watch or a watch source; resolve either to
        // the watch whose kind applies.
        watchCidOfOwner: (owner_cid) =>
            _prefixOf(owner_cid) === ENTITY.WATCH_SOURCE
                ? (sourceToWatch.get(owner_cid) ?? null)
                : owner_cid,
    };
}

/**
 * The switched-off things, each carrying the owner cid its link should open, the
 * function + level that head its group in the Monitor's expansion, and the
 * children its switch silenced.
 *
 * ★ There is deliberately no separate count function. The Monitor's Disabled
 * number is this list's length — see Inventory.js, which derives all three of
 * its counts from the rows themselves, so a number on the summary line cannot
 * disagree with the rows behind it. A rollup computed down its own path is the
 * copy that eventually contradicts the original, and migration 0015 is the
 * standing lesson on what that costs.
 *
 * Which is also why children hang off a row instead of sitting beside it: they
 * are the same decision seen from below, and a list whose length counted them
 * would report one switch as four things the user has to go and fix.
 *
 * DERIVED on every read and never stored.
 */
export async function listDisabled(App) {
    return nestDisabled(await readDisabled(App));
}

// ============================================================================
// BOOT AUDIT
// ============================================================================

/**
 * Warn about any `enabled` column the schema has and this registry does not.
 *
 * The twin of auditCidCoverage, and for the same reason: the failure mode of a
 * registry is not a crash, it is a quiet undercount. A new disable-able table
 * added without an entry here works perfectly — the switch saves, the engine
 * honours it — and is simply missing from the inventory forever, which nobody
 * notices because the inventory looks fine.
 */
export async function auditDisableCoverage(App, db = App.Database) {
    if (typeof db?.listColumns !== 'function') return [];

    let columns;
    try {
        columns = await db.listColumns();
    } catch (error) {
        log(App, 'WARN', 'Disableable', 'Could not enumerate columns', error);
        return [];
    }

    const declared = new Set(DISABLEABLE.map(e => `${e.table}.${e.column}`));

    const undeclared = columns
        .filter(({ table, column }) =>
            column === 'enabled' &&
            !declared.has(`${table}.${column}`) &&
            !table.endsWith('_dict'))
        .map(({ table }) => `${table}.enabled`);

    if (undeclared.length > 0) {
        log(App, 'WARN', 'Disableable',
            `${undeclared.length} enabled column(s) not declared in DISABLEABLE — the ` +
            `System Monitor will not count what a user switches off there. Add an entry ` +
            `in server/classes/storage/Disableable.js: ${undeclared.join(', ')}`);
    } else {
        log(App, 'INFO', 'Disableable',
            `Disable coverage audit clean — ${declared.size} switch(es), all accounted for`);
    }

    return undeclared;
}
