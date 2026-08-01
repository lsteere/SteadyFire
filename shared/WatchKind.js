// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// WATCH vs SCHEDULE — the one place that tells them apart
// ============================================================================
// A Watch and a Do Schedule share the `watch` table, and that is a storage
// decision the USER never agreed to. To them these are two different things in
// two different places:
//
//   Watch     something happens → check conditions → run something
//   Schedule  a moment arrives → run something
//
// They live on separate pages, are created from separate buttons, and read as
// separate ideas. The only thing that makes one a Schedule is that EVERY one of
// its sources fires on the clock (`fire_mode = 'schedule_do'`); a record with
// even one device condition is a Watch.
//
// ★ That rule used to be written down in two places — watchFireMode() in the
// client's helpers, and again as a hand-rolled COUNT comparison in the server's
// watchesReferencingMod(). Two copies of a classification is not a duplication
// you notice: both were correct, and a THIRD consumer simply never learned the
// rule existed and filed every schedule under "Watch". Grouping schedules under
// watches has come back repeatedly for exactly this reason, so the rule now has
// one home and every consumer asks it rather than restating it.
//
// The SQL fragment lives here too, beside the predicate it must agree with.
// Keeping them in one file is the point: if the definition ever changes, the
// two expressions of it are a screen apart rather than a repository apart.
// ============================================================================

/** fire_mode of a source that fires on the clock rather than on a device. */
export const SCHEDULE_FIRE_MODE = 'schedule_do';

/** What kind of record the user thinks they are looking at. */
export const WATCH_KIND = Object.freeze({
    WATCH:    'watch',
    SCHEDULE: 'schedule',
});

/**
 * Classify a record from its sources.
 *
 * A record with NO sources is a Watch: an empty schedule is not a schedule, and
 * calling it one would file a half-built record under a page its author never
 * opened. (This is the same `sources.length > 0` guard watchFireMode has always
 * carried.)
 *
 * @param {Array<{fire_mode?: string}>} sources
 * @returns {'watch'|'schedule'}
 */
export function watchKindOf(sources) {
    const list = sources || [];
    return list.length > 0 && list.every(s => s.fire_mode === SCHEDULE_FIRE_MODE)
        ? WATCH_KIND.SCHEDULE
        : WATCH_KIND.WATCH;
}

/**
 * The same rule as a SQL predicate, for callers that only have the table.
 *
 * Correlates on `<alias>.watch_cid`, so the caller supplies the alias of the
 * `watch` row in scope. Returns 1 for a Schedule and 0 for a Watch, matching
 * watchKindOf including the no-sources case.
 *
 * @param {string} alias - alias of the `watch` table in the surrounding query
 */
export function isScheduleSql(alias = 'w') {
    return `(
        (SELECT COUNT(*) FROM watch_source s WHERE s.watch_cid = ${alias}.watch_cid) > 0
        AND (SELECT COUNT(*) FROM watch_source s WHERE s.watch_cid = ${alias}.watch_cid) =
            (SELECT COUNT(*) FROM watch_source s WHERE s.watch_cid = ${alias}.watch_cid
              AND s.fire_mode = '${SCHEDULE_FIRE_MODE}')
    )`;
}
