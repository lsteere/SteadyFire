-- ============================================================================
-- 2029 — the monitor on home is a choice of three          (schema v2.29)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The PostgreSQL half of 2029. See the .sqlite.sql file beside this one for what
-- the change means and why a missing key becomes "never" — this file exists only
-- because JSON surgery has no portable spelling, and a migration whose whole
-- body is one dialect's JSON functions cannot be the generic file.

UPDATE user_account
   SET settings = (
           (settings::jsonb - 'show_subsystem_monitor')
           || jsonb_build_object(
                  'system_monitor_on_home',
                  CASE WHEN settings::jsonb ->> 'show_subsystem_monitor' = '1'
                       THEN 'always'
                       ELSE 'never'
                  END
              )
       )::text;
