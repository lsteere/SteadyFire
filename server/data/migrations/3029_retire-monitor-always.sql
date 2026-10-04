-- ============================================================================
-- 3029 — "System Monitor on Home: Always" is retired   (schema v3.29)
-- The Monitor grew to more cards than a Home screen can carry at all times, so
-- Home now shows either the cards that are surfacing something ("when_needed")
-- or none ("never"). Every account on "always" moves to "when_needed" — the
-- nearest choice that still shows them a problem on Home.
--
-- The settings column is JSON written by JSON.stringify (no spaces), so a text
-- REPLACE of the one key/value pair is exact, and works the same on SQLite and
-- Postgres. New accounts are stamped "when_needed" by UserService.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

UPDATE user_account
   SET settings = REPLACE(settings, '"system_monitor_on_home":"always"', '"system_monitor_on_home":"when_needed"')
 WHERE settings LIKE '%"system_monitor_on_home":"always"%';
