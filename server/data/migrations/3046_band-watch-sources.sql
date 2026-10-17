-- ============================================================================
-- 3046 — watches move onto bands   (schema v3.46)
-- design/Ranges_Design.md §1.9, §7, §11
--
-- A watch on a reading now asks for a BAND of a Range ("Crawl space enters
-- Pipes sweating", "Back door enters Left open long or worse"), not a number,
-- and not "stayed this way for N seconds". The threshold lives in the Range,
-- where every page can read it; the watch keeps only what to DO.
--
--   target_type 'band'  target_cid is the reading (an attribute cid, a
--                       calculated reading, or a group's "Group.<uuid>:<attr>"),
--                       range_cid the Range, internal_value its band_id, and
--                       comparison_operator 'eq' (enters it) or 'gte' (enters
--                       it or worse, by level).
--   range_cid           new. NULL on a band source means no band is chosen —
--                       the watch reports it (needs_band) until one is.
--
-- Hold is gone: "stayed open 10 minutes" is a time Range's band. Reminders stay
-- on the watch (recurring_interval_minutes, max_repeats) — they are about
-- responding, not about what the condition is.
--
-- NO CONVERTER (§11): measured 0 numeric sources on both boxes and 3 hold
-- sources on one watch. Every hold source and every numeric comparison becomes
-- a band source with no band chosen, keeping its reading, its Run and its
-- reminders; the user picks the band by hand. Nothing is deleted.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE watch_source ADD COLUMN range_cid text;

UPDATE watch_source
   SET target_type         = 'band',
       range_cid           = NULL,
       internal_value      = NULL,
       comparison_operator = 'eq',
       threshold_value     = NULL,
       fire_mode           = 'change'
 WHERE target_type IN ('cluster', 'group')
   AND (fire_mode = 'hold' OR COALESCE(comparison_operator, 'eq') <> 'eq');

ALTER TABLE watch_source DROP COLUMN hold_duration_seconds;

-- The countdown a person can cancel is a reminder now.
UPDATE authz_command SET command = 'watch.reminder.cancel' WHERE command = 'watch.hold.cancel';
