-- ============================================================================
-- 5012 — Holidays and special dates are shown unless hidden       (schema v5.12)
-- Hand-written schema + data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Every holiday and special date the house offers is now on everyone's
-- Organizer, on Coming Up on its day unless that person chose otherwise (user,
-- 2026-11-23). The choice moved from Settings › Preferences onto each date's
-- own row, so the sheet that picked them, and the command it read, are gone.
--
-- A person with no row for a house date sees it "On the day". `hidden` is the
-- one new answer: off Coming Up, and off the Reminders and Calendar views, but
-- still in List view so it can be shown again. It answers WHETHER; notice_days
-- still answers HOW EARLY, and is kept while hidden. Only a house date can be
-- hidden — a reminder shared with you keeps its notice, nothing more.
--
-- Existing rows keep their notices. Their `hidden` is 0: they were rows a person
-- chose to see.

ALTER TABLE organizer_date_notice ADD COLUMN hidden integer NOT NULL DEFAULT 0;

DELETE FROM authz_command WHERE command = 'organizer.getDateOptions';
