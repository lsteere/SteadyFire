-- ============================================================================
-- 3034 — tell the admins when backups stop working   (schema v3.34)
-- The `backup` subsystem (design/Backup_Design.md §7) is alerting: a confirmed
-- DOWN — no good backup in config.backup.overdue_days (default 3), or the last
-- two scheduled runs both failed — fires `backup.unreachable`; the first good
-- backup after that fires `backup.reachable`. These are the two system routines
-- HealthMonitor speaks through, like every other alerting subsystem.
--
-- The message is fixed text: fireSubsystem passes no reason. The pip's gap and
-- the Backup card say WHY; the notice only has to send someone there.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.687389a7-7127-4fc3-8af5-cf1a1a234f5a', 'Backups Not Working',
       'Fires once when there has been no good bootable backup for 3 days (backup.overdue_days in the server config), or the last two scheduled backups both failed. Open Server Config → Backup to see why.',
       1, '2026-10-06T00:00:00.000Z', 'backup.unreachable', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'backup.unreachable');

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.16bf55dd-e1cc-4463-8c6e-cd6a3079f8bf', 'Backups Working Again',
       NULL,
       1, '2026-10-06T00:00:00.000Z', 'backup.reachable', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'backup.reachable');

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel)
SELECT r.routine_cid, 1, 'notify',
       '{"channels":["app_notification","email"],"message":"Backups have stopped working. Open Server Config → Backup to see why.","audience":["role:admin"]}',
       0, 'continue', 1, 0
  FROM routine r
 WHERE r.routine_cid = 'Rout.687389a7-7127-4fc3-8af5-cf1a1a234f5a'
   AND NOT EXISTS (SELECT 1 FROM routine_action a WHERE a.routine_cid = r.routine_cid);

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel)
SELECT r.routine_cid, 1, 'notify',
       '{"channels":["app_notification","email"],"message":"Backups are working again.","audience":["role:admin"]}',
       0, 'continue', 1, 0
  FROM routine r
 WHERE r.routine_cid = 'Rout.16bf55dd-e1cc-4463-8c6e-cd6a3079f8bf'
   AND NOT EXISTS (SELECT 1 FROM routine_action a WHERE a.routine_cid = r.routine_cid);
