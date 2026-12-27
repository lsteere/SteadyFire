-- ============================================================================
-- 5055 — Repeating reminders and to-dos                        (schema v5.55)
-- Hand-written schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A reminder repeated every year or not at all, and a to-do never did (user,
-- 2026-12-24). Both now carry one rule, read by shared/DateRules.js.
--
-- repeat_unit      'day', 'week', 'month' or 'year'; NULL = does not repeat
-- repeat_every     every how many of them, 1 or more
-- repeat_weekdays  weeks only: digits, 0 = Sunday ('24' = Tuesday and Thursday)
-- repeat_month_by  months only: 'date' (the 15th), 'nth' (the 2nd Tuesday) or
--                  'last' (the last Friday), read from the first day
-- repeat_until     the last day it may fall on; NULL = never ends
--
-- A to-do item's due date moves on when it is checked off, so it has three more:
--
-- repeat_from      'due' = counted from the due date, 'done' = from the day it
--                  was done
-- repeat_start     the due date the repeat was set on: one on the 31st is still
--                  on the 31st after a February
-- last_done_on     the day it was last checked off

ALTER TABLE organizer_entry ADD COLUMN repeat_unit text;
ALTER TABLE organizer_entry ADD COLUMN repeat_every integer;
ALTER TABLE organizer_entry ADD COLUMN repeat_weekdays text;
ALTER TABLE organizer_entry ADD COLUMN repeat_month_by text;
ALTER TABLE organizer_entry ADD COLUMN repeat_until text;

UPDATE organizer_entry SET repeat_unit = 'year', repeat_every = 1 WHERE repeats_yearly = 1;
ALTER TABLE organizer_entry DROP COLUMN repeats_yearly;

ALTER TABLE organizer_item ADD COLUMN repeat_unit text;
ALTER TABLE organizer_item ADD COLUMN repeat_every integer;
ALTER TABLE organizer_item ADD COLUMN repeat_weekdays text;
ALTER TABLE organizer_item ADD COLUMN repeat_month_by text;
ALTER TABLE organizer_item ADD COLUMN repeat_until text;
ALTER TABLE organizer_item ADD COLUMN repeat_from text;
ALTER TABLE organizer_item ADD COLUMN repeat_start text;
ALTER TABLE organizer_item ADD COLUMN last_done_on text;

-- The times of a repeating reminder that were skipped, or changed on their own
-- (a one-time reminder stands in for that one). A row each, so two people
-- skipping different days keep both.

CREATE TABLE organizer_date_skip (
    entry_id text NOT NULL,
    skip_day text NOT NULL,
    CONSTRAINT organizer_date_skip_pkey PRIMARY KEY (entry_id, skip_day)
);
