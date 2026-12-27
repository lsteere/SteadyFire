-- ============================================================================
-- 5036 — A due date on a to-do item                            (schema v5.36)
-- Hand-written migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A to-do item can be due on a day, at a time or all day (user, 2026-12-09).
-- It is then on the Organizer's Calendar and on Coming Up like a reminder;
-- unlike one, an item not done stays on Coming Up, overdue, until it is
-- checked off. The date is the item's own, never a reminder tied to it: an
-- item already has a row, and moves, archives and merges on its own.
--
-- due_date     'YYYY-MM-DD' on the server clock; NULL = no due date
-- due_time     'HH:MM', or NULL for all day — a deadline, never a span
-- notice_days  how early it reaches Coming Up (one of the notices offered)

ALTER TABLE organizer_item ADD COLUMN due_date text;
ALTER TABLE organizer_item ADD COLUMN due_time text;
ALTER TABLE organizer_item ADD COLUMN notice_days integer;
