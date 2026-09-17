-- ============================================================================
-- 3004 — the speaker routines say something   (schema v3.4)
-- A fresh install showed Speaker Unavailable and Speaker Restored as BROKEN:
-- both system routines had no actions. 2024 created them as alerts with a
-- message but no delivery rows, and 2036 made a notify action only for alerts
-- that had some. Every other system routine ships its notify; these two now do.
--
-- Guarded per routine, so a box that already carries an action keeps its own.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel)
SELECT r.routine_cid, 1, 'notify',
       '{"channels":["app_notification","email"],"message":"A speaker this server uses is no longer connected.","audience":["all"]}',
       0, 'continue', 1, 1
  FROM routine r
 WHERE r.routine_cid = 'Rout.5ub50005-0000-4000-8000-000000000005'
   AND NOT EXISTS (SELECT 1 FROM routine_action a WHERE a.routine_cid = r.routine_cid);

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel)
SELECT r.routine_cid, 1, 'notify',
       '{"channels":["app_notification","email"],"message":"The speaker is connected again.","audience":["all"]}',
       0, 'continue', 1, 1
  FROM routine r
 WHERE r.routine_cid = 'Rout.5ub50006-0000-4000-8000-000000000006'
   AND NOT EXISTS (SELECT 1 FROM routine_action a WHERE a.routine_cid = r.routine_cid);
