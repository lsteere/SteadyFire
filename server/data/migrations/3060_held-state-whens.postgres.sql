-- ============================================================================
-- 3060 — "left open" is a time on the When   (schema v3.60)
-- design/Time_In_State_Design.md §5 (Roadmap step 10, D9)
--
-- How long a STATE lasts is typed on the state When: "Back door · is Open ·
-- for at least 10 minutes" — watch_source.held_seconds, null for a When that
-- fires the moment the state is entered. Watching an "Open for" duration
-- through its Range's bands is retired: it needed a Range built first, and a
-- band per time limit. Duration Ranges stay, to shade the chip.
--
-- Every band When on a duration converts EXACTLY: the reading without its
-- "~<State>" suffix, the State as its value, and the band's lower edge — when
-- the stay reached that band — as held_seconds. 'eq' and 'gte' both fired
-- once, when the stay first reached it, so both become the same When.
-- Reminders carry over. A band When naming no band (needs_band) is left as it
-- is: there is no time to carry, and it is fixed by hand. Measured 2026-10-22:
-- this box has one ("All Door Sensors → Open for · Left Open", band 2, 60 s).
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE watch_source ADD COLUMN held_seconds integer;

UPDATE watch_source
   SET held_seconds = (SELECT b.lower_bound FROM range_band b
                        WHERE b.range_cid = watch_source.range_cid
                          AND b.band_id = CAST(watch_source.internal_value AS integer)),
       internal_value      = substr(target_cid, strpos(target_cid, '~') + 1),
       target_cid          = substr(target_cid, 1, strpos(target_cid, '~') - 1),
       target_type         = CASE WHEN target_cid LIKE 'Group.%' THEN 'group' ELSE 'cluster' END,
       comparison_operator = 'eq',
       range_cid           = NULL
 WHERE target_type = 'band'
   AND strpos(target_cid, '~') > 0
   AND EXISTS (SELECT 1 FROM range_band b
                WHERE b.range_cid = watch_source.range_cid
                  AND b.band_id = CAST(watch_source.internal_value AS integer)
                  AND b.lower_bound > 0);
