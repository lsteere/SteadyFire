-- ============================================================================
-- 0027 — one spelling per origin, in the rows too
-- ============================================================================
-- event_log.initiated_by names WHO caused a change, and the event timeline
-- draws one icon per value. The set of values is now declared once, in ORIGIN
-- (shared/Shared.js), and anything outside it renders as an unrecognized
-- origin. Two spellings in the table were never in that set:
--
--   'level_default' — what the configured brightness-on-activation lookup was
--                     called before it became a curve. Nothing has written it
--                     since 2026-06-29; every row sits on a LevelControl
--                     cluster and is the exact change the code now attributes
--                     to 'curve'. Renaming them is not a reinterpretation — it
--                     is the same event under the name it kept.
--
--   'schedule'      — already migrated to 'schedule_do' by 0025. Repeated here
--                     only as a no-op safety net for a database that somehow
--                     skipped it; the client no longer has a key for it, so a
--                     survivor would show as unrecognized.
--
-- Leaving them would mean an audit trail that reports its own history as
-- broken, and a real drift (a rename that got away from us) would be lost in
-- the noise of two known-stale values.
-- ============================================================================

UPDATE event_log SET initiated_by = 'curve'       WHERE initiated_by = 'level_default';
UPDATE event_log SET initiated_by = 'schedule_do' WHERE initiated_by = 'schedule';
