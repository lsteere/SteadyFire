-- ============================================================================
-- 5015 — retire the schedule_allow.status command   (schema v5.15)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- schedule_allow.status answered "is this Allow schedule open, and until
-- when?" Nothing ever sent it — not the app, not the MCP bridge — so it and
-- the two ScheduleAllow methods that served it (status, nextEdge) are gone.
-- nextEdge also gave the wrong edge whenever an overnight window overlapped
-- the next day's.
--
-- Its authz row goes with it: a row naming a command no handler serves is
-- reported as stale policy on every boot.

DELETE FROM authz_command WHERE command = 'schedule_allow.status';
