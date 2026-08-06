// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DISABLEABLE REGISTRY
// ============================================================================
// Everything a user can switch off, declared once.
//
// Nine things carry a disable, spread across eight tables and three editors,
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
//   listDisabled         the switched-off rows, each tagged with the function and
//                        level that head its group in the Monitor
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
//   retention_policy.is_active, sound_library.is_active
//       server config rows with no UI. Nobody switched them off.
//   notification_channel.is_active, notification_pref.is_active
//       per-user settings on one screen the user owns. A checkbox you unticked
//       on your own notification grid is not one you forget — and being
//       forgettable is the whole value of an inventory.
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
// ─── The counting rule ──────────────────────────────────────────────────────
//
// Count only the HIGHEST-LEVEL disabled thing: a child counts only when its
// parent is enabled. A disabled watch with three enabled When rows is ONE
// item, not four. Without this the numbers balloon with rows the user cannot
// act on separately — switching the watch back on restores all of them at
// once, so they were never four decisions.
//
// That is what `parent_join` expresses: the SQL that reaches a row's owner, and
// the condition under which the owner is still live. A row with no parent_join
// is top-level and always counts.
// ============================================================================

import { log, cidName } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { isScheduleSql } from '../../../shared/WatchKind.js';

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
    ALERT:    'alert',
    MODE:     'mode',
    DEVICE:   'device',
    // Curves cannot be DISABLED (no `enabled` column, no registry entry) — this
    // entry exists for the Broken inventory only, which files a curve whose
    // points cannot be placed on the clock.
    CURVE:    'curve',
});

export const LEVEL = Object.freeze({
    RECORD:      'record',        // the thing itself
    WHEN:        'when',          // Watch → When
    TIME_FRAME:  'time_frame',    // Schedule → Time-Frame (the Do grid's rows)
    RUN:         'run',           // Watch / Schedule → Run
    MODE:        'mode',          // the mode modifier
    ALLOW:       'allow',         // the Allow-schedule modifier
    ACTIONS:     'actions',       // Routine / Alert → Actions
    ON_SELECT:   'on_select',     // Mode → On Select
    ON_DESELECT: 'on_deselect',   // Mode → On Deselect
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
//   parent_join  { sql, where } reaching the owner, for the highest-level rule.
//                Omit for a top-level record.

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
        parent_join: {
            sql:   'JOIN watch p ON p.watch_cid = t.watch_cid',
            where: 'p.enabled = 1',
        },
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
        extra_sql: 't.modifier AS modifier',
        parent_join: {
            sql:   'JOIN watch p ON p.watch_cid = t.watch_cid',
            where: 'p.enabled = 1',
        },
        owner_sql: 't.watch_cid',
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
        parent_join: {
            sql:   'JOIN routine p ON p.routine_cid = t.routine_cid',
            where: 'p.enabled = 1',
        },
        owner_sql: 't.routine_cid',
    },

    // ── Alert ───────────────────────────────────────────────────────────────
    {
        // Only USER alerts can be switched off — ALERT_UPDATE refuses `enabled`
        // on a system alert — so no filter is needed here to keep system alerts
        // out of the count. They cannot be in it.
        table:     'alert_',
        column:    'enabled',
        id_column: 'alert_id',
        function:  FUNCTION.ALERT,
        level:     LEVEL.RECORD,
        owner_cid: row => row.id,
        label_sql: 't.name',
    },
    {
        // ★ The most consequential row in the whole inventory. A system alert
        // cannot be disabled, but its ACTIONS can — so "Matter Server
        // Unreachable" can be alive and still reach nobody. That state is
        // invisible everywhere else in the UI; you would have to open the alert
        // to find it.
        table:     'alert_action',
        column:    'enabled',
        id_column: 'action_id',
        function:  FUNCTION.ALERT,
        level:     LEVEL.ACTIONS,
        owner_cid: row => row.owner,
        label_sql: 'p.name',
        parent_join: {
            sql:   'JOIN alert_ p ON p.alert_id = t.alert_id',
            where: 'p.enabled = 1',
        },
        owner_sql: 't.alert_id',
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
        // A run row's parent is whatever owns it, and that differs per row, so
        // it cannot be a JOIN. Resolved in JS instead — see _liveOwners().
        parent_kind: 'action_owner',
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
]);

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
 * Every switched-off row the registry knows about, already filtered by the
 * highest-level rule and tagged with its function and level.
 *
 * One query per entry (nine small ones), because the alternative is a UNION
 * over tables with different shapes and different parent rules — longer, and
 * wrong the first time a tenth table does something the union did not
 * anticipate.
 *
 * @param {object} App
 * @returns {Promise<Array<{function: string, level: string, id: string, owner: string, label: string|null}>>}
 */
export async function readDisabled(App) {
    const out = [];
    const ctx = await _buildContext(App);

    for (const Entry of DISABLEABLE) {
        const join   = Entry.parent_join?.sql   ?? '';
        const parent = Entry.parent_join?.where ?? '1=1';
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
                  WHERE t.${Entry.column} = 0 AND ${parent}`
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

        // Run rows whose owner has itself been switched off are already covered
        // by the owner's own entry, so they must not be counted twice. Their
        // owner varies per row, which is why this cannot be the SQL join the
        // other sub-row entries use.
        if (Entry.parent_kind === 'action_owner') {
            const live = await _liveOwners(App, rows.map(r => r.owner));
            rows = rows.filter(r => live.has(r.owner));
        }

        for (const row of rows) {
            const owner = Entry.owner_cid(row);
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
                label:    row.label ?? await cidName(App, ctx.watchCidOfOwner(owner)),
            });
        }
    }

    return out;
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
 * Of the given owner cids, the ones whose owning record is still switched ON.
 *
 * An `action` row can be owned by a watch, a watch SOURCE or a mode, and each
 * lives in a different table — so "is my parent live?" is three questions, not
 * one. A watch source's own parent is its watch, so a run row under a disabled
 * watch is excluded through two hops.
 *
 * A mode has no switch of its own (mode.is_active is which mode is SELECTED,
 * not whether it is enabled), so a mode's run rows have no parent that can be
 * off and always count.
 */
async function _liveOwners(App, ownerCids) {
    const live = new Set();
    const byPrefix = new Map();
    for (const cid of new Set(ownerCids)) {
        const prefix = _prefixOf(cid);
        if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
        byPrefix.get(prefix).push(cid);
    }

    for (const [prefix, cids] of byPrefix) {
        if (prefix === ENTITY.MODE) {
            // No parent switch exists — always live.
            for (const cid of cids) live.add(cid);
            continue;
        }

        const holes = cids.map(() => '?').join(',');
        let rows = [];
        if (prefix === ENTITY.WATCH) {
            rows = await App.Database.all(
                `SELECT watch_cid AS cid FROM watch
                  WHERE enabled = 1 AND watch_cid IN (${holes})`, cids);
        } else if (prefix === ENTITY.WATCH_SOURCE) {
            rows = await App.Database.all(
                `SELECT s.source_cid AS cid
                   FROM watch_source s
                   JOIN watch w ON w.watch_cid = s.watch_cid
                  WHERE s.enabled = 1 AND w.enabled = 1
                    AND s.source_cid IN (${holes})`, cids);
        } else {
            // Unknown owner kind — count it rather than silently drop it. A
            // missing row is a lie the user cannot detect; a spurious one they
            // can at least click on.
            for (const cid of cids) live.add(cid);
            continue;
        }
        for (const row of rows) live.add(row.cid);
    }

    return live;
}

/**
 * The switched-off rows, each carrying the owner cid its link should open and
 * the function + level that head its group in the Monitor's expansion.
 *
 * ★ There is deliberately no separate count function. The Monitor's Disabled
 * number is this list's length — see Inventory.js, which derives all three of
 * its counts from the rows themselves, so a number on the summary line cannot
 * disagree with the rows behind it. A rollup computed down its own path is the
 * copy that eventually contradicts the original, and migration 0015 is the
 * standing lesson on what that costs.
 *
 * DERIVED on every read and never stored.
 */
export async function listDisabled(App, fn = null, level = null) {
    const rows = await readDisabled(App);
    return rows.filter(r =>
        (fn    === null || r.function === fn) &&
        (level === null || r.level    === level));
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
