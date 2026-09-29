-- ============================================================================
-- 3014 — tell the admins when a routine looks stuck   (schema v3.14)
-- A run that sits on one step far longer than that step can take is reported
-- once, to the admins, by the system routine `run.stuck` (Routine.reportStuckRuns,
-- asked by the health poll). Found 2026-09-28: a run hung on a Play for fifteen
-- hours, and a run started by a watch or schedule that is then skipped as
-- "already running" tells nobody, so nothing in the house could have said so.
--
-- "Stuck" is judged per step: longer than what the step declares (a Wait's
-- delay, a Play's Duration) plus config.routines.stuck_minutes (default 10).
-- The notice never stops anything; the Stop is on the routine's page.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.e602b30a-4946-481b-baf4-71faef2c3a50', 'Routine Stuck',
       'Fires once when a running routine has been on one step far longer than that step can take — longer than its own Wait or Duration, plus 10 minutes (routines.stuck_minutes in the server config). A stuck run holds its routine, so every later run of it is skipped as already running until it is stopped. Open the routine to stop it.',
       1, '2026-09-28T00:00:00.000Z', 'run.stuck', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'run.stuck');

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel, created_at)
SELECT 'Rout.e602b30a-4946-481b-baf4-71faef2c3a50', 1, 'notify',
       '{"channels":["app_notification","email"],"message":"{message}","audience":["role:admin"]}',
       0, 'continue', 1, 0, '2026-09-28T00:00:00.000Z'
 WHERE EXISTS (SELECT 1 FROM routine WHERE routine_cid = 'Rout.e602b30a-4946-481b-baf4-71faef2c3a50')
   AND NOT EXISTS (SELECT 1 FROM routine_action
                    WHERE routine_cid = 'Rout.e602b30a-4946-481b-baf4-71faef2c3a50');
