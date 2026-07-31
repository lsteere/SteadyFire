-- Give the schedule vocabulary one word per kind, all the way down to the data.
--
-- The client already says which kind of schedule it means — `scheduleAllowCids`,
-- `_scheduleAllowPicker`, `_scheduleDoGrid`, `isScheduleDo` — because "schedule"
-- alone names two different things and a reader cannot tell them apart:
--
--   Allow  a reusable predicate over time that GATES a watch (a span).
--   Do     a watch whose sources all fire on a clock moment.
--
-- Everything below the client still said the bare word, so the wire and the
-- schema were the last place the ambiguity lived. This migration finishes the
-- rename that commit 5d47563 started in the UI layer.
--
-- The Allow entity has never been written to on this install (zero rows in both
-- tables, zero 'schedule' modifier rows), so the table/column renames carry no
-- data. The two value renames DO touch live rows and are the reason this is a
-- migration rather than a patch:
--
--   watch_source.fire_mode  'schedule' -> 'schedule_do'   (the Do rows)
--   event_log.initiated_by  'schedule' -> 'schedule_do'   (history)
--
-- Rewriting the event_log label is deliberate. It renames how a past fire is
-- described, not what happened, and leaving it would force every reader to
-- understand both spellings forever.
--
-- The cid prefix moves with the entity: Sch -> SchAllow, and 'Sch' joins
-- RETIRED_ENTITY_PREFIXES in shared/cid.js so the startup audit reads an old row
-- as "old data, expected" instead of drift. The prefix rewrites below are
-- no-ops here (nothing to rewrite) but are correct for an install that does hold
-- Allow schedules.

-- ── The Allow entity: tables, column, index ──────────────────────────────────
ALTER TABLE schedule RENAME TO schedule_allow;
ALTER TABLE schedule_allow RENAME COLUMN schedule_cid TO schedule_allow_cid;

ALTER TABLE schedule_segment RENAME TO schedule_allow_segment;
ALTER TABLE schedule_allow_segment RENAME COLUMN schedule_cid TO schedule_allow_cid;

-- SQLite has no ALTER INDEX; drop and recreate under the new name.
DROP INDEX IF EXISTS idx_schedule_segment_cid;
CREATE INDEX idx_schedule_allow_segment_cid
    ON schedule_allow_segment (schedule_allow_cid);

-- ── The cid prefix: Sch -> SchAllow ──────────────────────────────────────────
-- 'Sch.' cannot match an already-migrated 'SchAllow.' (4th character differs),
-- so these are safe to re-read.
UPDATE schedule_allow
   SET schedule_allow_cid = 'SchAllow.' || substr(schedule_allow_cid, 5)
 WHERE schedule_allow_cid LIKE 'Sch.%';

UPDATE schedule_allow_segment
   SET schedule_allow_cid = 'SchAllow.' || substr(schedule_allow_cid, 5)
 WHERE schedule_allow_cid LIKE 'Sch.%';

UPDATE watch_mod
   SET ref_cid = 'SchAllow.' || substr(ref_cid, 5)
 WHERE ref_cid LIKE 'Sch.%';

-- ── The value renames ────────────────────────────────────────────────────────
-- The gating modifier names the Allow entity it points at.
UPDATE watch_mod    SET modifier     = 'schedule_allow' WHERE modifier     = 'schedule';

-- A source that fires on the clock is a Do row; Allow never fires.
UPDATE watch_source SET fire_mode    = 'schedule_do'    WHERE fire_mode    = 'schedule';
UPDATE event_log    SET initiated_by = 'schedule_do'    WHERE initiated_by = 'schedule';

-- ── Authorization rows follow the command names ──────────────────────────────
-- authz_command is keyed by the wire command string, so renaming the commands
-- without moving these rows would orphan all six. A command with no authz_command
-- row FAILS CLOSED (Commands.js), so the effect would be an Allow-schedule page
-- that denies everyone rather than a silent hole — but broken either way, and the
-- startup policy audit would report six unlisted handlers and six stale rows.
UPDATE authz_command SET command = 'schedule_allow.getAll' WHERE command = 'schedule.getAll';
UPDATE authz_command SET command = 'schedule_allow.get'    WHERE command = 'schedule.get';
UPDATE authz_command SET command = 'schedule_allow.create' WHERE command = 'schedule.create';
UPDATE authz_command SET command = 'schedule_allow.update' WHERE command = 'schedule.update';
UPDATE authz_command SET command = 'schedule_allow.delete' WHERE command = 'schedule.delete';
UPDATE authz_command SET command = 'schedule_allow.status' WHERE command = 'schedule.status';
