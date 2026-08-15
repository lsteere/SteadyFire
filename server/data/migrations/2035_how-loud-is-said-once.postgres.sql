-- ============================================================================
-- 2035 — how loud is said once                             (schema v2.35)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The PostgreSQL half of 2035. See the .sqlite.sql file beside this one for the
-- reasoning on all three removals — this file exists only because JSON surgery
-- has no portable spelling, and a migration carrying one dialect's JSON
-- functions cannot be the generic file. The two DROP COLUMNs are repeated here
-- rather than split into a third file so one dialect is one file to read.

ALTER TABLE routine DROP COLUMN level;

ALTER TABLE notification_pref DROP COLUMN min_level;

-- jsonb's `-` drops one key per application, so the three chain rather than
-- taking a variadic list the way SQLite's json_remove does.
UPDATE user_account
   SET settings = (
           settings::jsonb - 'quiet_hours_active' - 'quiet_start' - 'quiet_end'
       )::text
 WHERE settings IS NOT NULL;
