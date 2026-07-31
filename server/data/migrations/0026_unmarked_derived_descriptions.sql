-- ============================================================================
-- 0026 — a description the server wrote goes back to the server
-- ============================================================================
-- Migration 0023 moved the "who owns this text" flag INTO the text (a leading
-- "*"), backfilling from the old auto_derived_description boolean. That
-- backfill was only as good as the boolean it read, and the boolean is exactly
-- what 0023 exists to retire: nothing kept it agreeing with the text, so rows
-- whose description WAS generated but whose flag said 0 came through the
-- migration marked custom.
--
-- A description marked custom is never rebuilt. So those rows kept describing a
-- configuration that has since changed — a watch whose only routine was deleted
-- still reads 'Runs "Dimmer Switch (Office) — On"' on its card, directly under
-- the reason line saying it has no routine attached. The card contradicts
-- itself and no edit anywhere can fix it, because the generator has been told
-- to keep its hands off.
--
-- Clearing the field (rather than prefixing "*") hands it back: NULL already
-- means "server-owned, not yet derived" to isAutoName(), refreshAll() selects
-- on it, and the stale sentence is gone the moment this runs instead of
-- lingering until the next sweep.
--
-- The WHERE clause matches only text the GENERATOR can produce — the three
-- clause openings in AutoName._deriveWatch ('Runs "…"', 'Runs a N-step
-- schedule', 'In <mode> mode') — and only on rows whose NAME is already marked
-- auto, i.e. rows the old editor derived name and description together for. A
-- description somebody typed does not survive that pair of tests.
-- ============================================================================

UPDATE watch
   SET description = NULL
 WHERE name        LIKE '*%'
   AND description IS NOT NULL
   AND description NOT LIKE '*%'
   AND (   description LIKE 'Runs "%'
        OR description LIKE 'Runs a %-step schedule%'
        OR description LIKE 'In % mode%' );
