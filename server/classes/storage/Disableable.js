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
//   countDisabled        the inventory rollup — counts by function and level
//   listDisabled         the expanded detail for one function+level group
//   auditDisableCoverage boot check — warns about any `enabled` column the
//                        schema has and this registry does not, so the next
//                        such column cannot go uncounted unnoticed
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
// The Monitor groups by function (Watch, Routine, Alert, Mode, Device) and
// level (the editor section the switch lives in — When, Run, Actions, Mode).
// Both are named in the PRODUCT's words, not the schema's, because the list is
// read by whoever has to go fix it: "Watch → When" is a place they can picture,
// `watch_source` is not. The client maps these keys to its own i18n strings.
//
// ⚠ `action` IS POLYMORPHIC and is the reason `function` and `level` are
// functions rather than constants. One table holds a watch's Run list, a watch
// SOURCE's per-row Run override, and a mode's On Select / On Deselect list; the
// owner cid's prefix and `on_event` are what tell them apart. Declare it as a
// flat table→group mapping and a mode's runs file themselves under "Watch".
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

import { log } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';

// ============================================================================
// FUNCTION + LEVEL VOCABULARY
// ============================================================================
// Stable keys on the wire; the client owns the words. Kept here so a typo is a
// missing translation rather than a silently mis-filed group.

export const FUNCTION = Object.freeze({
    WATCH:   'watch',
    ROUTINE: 'routine',
    ALERT:   'alert',
    MODE:    'mode',
    DEVICE:  'device',
});

export const LEVEL = Object.freeze({
    RECORD:      'record',        // the thing itself
    WHEN:        'when',          // Watch → When
    RUN:         'run',           // Watch → Run
    MODE:        'mode',          // Watch → the mode modifier
    ACTIONS:     'actions',       // Routine / Alert → Actions
    ON_SELECT:   'on_select',     // Mode → On Select
    ON_DESELECT: 'on_deselect',   // Mode → On Deselect
});

// An `action` row's owner prefix → the function it belongs to. The table alone
// cannot say; see the polymorphism note in the header.
const _ACTION_OWNER_FUNCTION = Object.freeze({
    [ENTITY.WATCH]:        FUNCTION.WATCH,
    [ENTITY.WATCH_SOURCE]: FUNCTION.WATCH,
    [ENTITY.MODE]:         FUNCTION.MODE,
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
    // ── Watch ───────────────────────────────────────────────────────────────
    {
        table:     'watch',
        column:    'enabled',
        id_column: 'watch_cid',
        function:  FUNCTION.WATCH,
        level:     LEVEL.RECORD,
        owner_cid: row => row.id,
        label_sql: 't.name',
    },
    {
        table:     'watch_source',
        column:    'enabled',
        id_column: 'source_cid',
        function:  FUNCTION.WATCH,
        level:     LEVEL.WHEN,
        owner_cid: row => row.owner,
        label_sql: 'p.name',
        parent_join: {
            sql:   'JOIN watch p ON p.watch_cid = t.watch_cid',
            where: 'p.enabled = 1',
        },
        owner_sql: 't.watch_cid',
    },
    {
        // The mode modifier — new in 0029. Has no id of its own (the table is
        // keyed by watch_cid + modifier + ref_cid), so the referenced mode cid
        // identifies the row well enough for a list the user only reads.
        table:     'watch_mod',
        column:    'enabled',
        id_column: 'ref_cid',
        function:  FUNCTION.WATCH,
        level:     LEVEL.MODE,
        owner_cid: row => row.owner,
        label_sql: 'p.name',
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
        function:  row => _ACTION_OWNER_FUNCTION[_prefixOf(row.owner)] ?? FUNCTION.WATCH,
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
            out.push({
                function: typeof Entry.function === 'function' ? Entry.function(row) : Entry.function,
                level:    typeof Entry.level    === 'function' ? Entry.level(row)    : Entry.level,
                id:       row.id,
                owner:    Entry.owner_cid(row),
                label:    row.label ?? null,
            });
        }
    }

    return out;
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
 * The System Monitor rollup: how many switched-off things there are, grouped by
 * function and level.
 *
 * DERIVED on every read and never stored. A stored count is a second copy of a
 * fact the tables already hold, and migration 0015 is the standing lesson on
 * what happens when the copy and the original disagree.
 *
 * @returns {Promise<Array<{function: string, level: string, count: number}>>}
 */
export async function countDisabled(App) {
    const rows   = await readDisabled(App);
    const counts = new Map();

    for (const row of rows) {
        const key = `${row.function} ${row.level}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    return [...counts].map(([key, count]) => {
        const [fn, level] = key.split(' ');
        return { function: fn, level, count };
    }).sort((a, b) => a.function === b.function
        ? a.level.localeCompare(b.level)
        : a.function.localeCompare(b.function));
}

/**
 * The expanded detail for one function+level group — what the user sees after
 * tapping a count, each row carrying the owner cid its link should open.
 *
 * Fetched on demand rather than riding the rollup: the counts poll with
 * SYSTEM_STATUS every 12s and this payload has no business on that loop.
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
