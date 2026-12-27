-- ============================================================================
-- 5054 — Dismiss a line on Coming Up                           (schema v5.54)
-- Hand-written schema migration (PostgreSQL).
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A snooze with no time to come back is a dismissal (user, 2026-12-24): the line
-- is off this person's Coming Up for good. Everything else is a snooze's own —
-- one person's, and of ONE start (starts_at), so a reminder that is moved, and a
-- repeating one's next time, is back.
--
-- until_at    may be NULL now: dismissed.

ALTER TABLE organizer_snooze ALTER COLUMN until_at DROP NOT NULL;
