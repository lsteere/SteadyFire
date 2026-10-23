-- ============================================================================
-- 3061 — tell the admins when the server runs short of memory or disk, or hot
-- The `memory`, `disk` and `temperature` subsystems (HealthMonitor, read by
-- HostResources.js) are alerting: a reading past its config.health limit for
-- fail_threshold checks fires `<key>.unreachable`; coming back past the limit
-- by the recovery margin fires `<key>.reachable`. These are the six system
-- routines HealthMonitor speaks through, like every other alerting subsystem.
--
-- The message is fixed text: fireSubsystem passes no reason. The System card
-- names the figure and the part; the notice only has to send someone there.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.799c2964-1649-45d2-b9da-e882b37f262b', 'Memory Low',
       'Fires once when the server''s available memory stays under its limit — 10% unless changed under System Settings → Advanced → Health — for several health checks in a row. Open the System Monitor to see it.',
       1, '2026-10-22T00:00:00.000Z', 'memory.unreachable', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'memory.unreachable');

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.e2d7e023-c131-43c9-989e-bd7f18cc7e7a', 'Memory Normal',
       NULL,
       1, '2026-10-22T00:00:00.000Z', 'memory.reachable', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'memory.reachable');

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.6cdc33da-18e5-423f-9a16-0e50db25de00', 'Disk Almost Full',
       'Fires once when the space available on the disk holding the database stays under its limit — 10% unless changed under System Settings → Advanced → Health — for several health checks in a row. A full disk stops the server saving anything.',
       1, '2026-10-22T00:00:00.000Z', 'disk.unreachable', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'disk.unreachable');

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.ca0743d3-1d38-425d-b9a4-7b1e15fec6db', 'Disk Space Normal',
       NULL,
       1, '2026-10-22T00:00:00.000Z', 'disk.reachable', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'disk.reachable');

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.e57c4152-ca2e-4aa9-89cd-f88476927a24', 'System Too Hot',
       'Fires once when a temperature sensor on the server stays at or over its limit for several health checks in a row — the sensor''s own limit when it states one, otherwise 80 °C unless changed under System Settings → Advanced → Health. Open the System Monitor to see which part.',
       1, '2026-10-22T00:00:00.000Z', 'temperature.unreachable', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'temperature.unreachable');

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.f4b37abf-adb8-4c33-86d2-256f78c4f138', 'System Temperature Normal',
       NULL,
       1, '2026-10-22T00:00:00.000Z', 'temperature.reachable', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'temperature.reachable');

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel)
SELECT r.routine_cid, 1, 'notify',
       '{"channels":["app_notification","email"],"message":"The server is running low on memory. Open the System Monitor to see it.","audience":["role:admin"]}',
       0, 'continue', 1, 0
  FROM routine r
 WHERE r.routine_cid = 'Rout.799c2964-1649-45d2-b9da-e882b37f262b'
   AND NOT EXISTS (SELECT 1 FROM routine_action a WHERE a.routine_cid = r.routine_cid);

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel)
SELECT r.routine_cid, 1, 'notify',
       '{"channels":["app_notification","email"],"message":"The server''s memory is back to normal.","audience":["role:admin"]}',
       0, 'continue', 1, 0
  FROM routine r
 WHERE r.routine_cid = 'Rout.e2d7e023-c131-43c9-989e-bd7f18cc7e7a'
   AND NOT EXISTS (SELECT 1 FROM routine_action a WHERE a.routine_cid = r.routine_cid);

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel)
SELECT r.routine_cid, 1, 'notify',
       '{"channels":["app_notification","email"],"message":"The server''s disk is almost full. Open the System Monitor to see how much is left.","audience":["role:admin"]}',
       0, 'continue', 1, 0
  FROM routine r
 WHERE r.routine_cid = 'Rout.6cdc33da-18e5-423f-9a16-0e50db25de00'
   AND NOT EXISTS (SELECT 1 FROM routine_action a WHERE a.routine_cid = r.routine_cid);

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel)
SELECT r.routine_cid, 1, 'notify',
       '{"channels":["app_notification","email"],"message":"The server''s disk has room again.","audience":["role:admin"]}',
       0, 'continue', 1, 0
  FROM routine r
 WHERE r.routine_cid = 'Rout.ca0743d3-1d38-425d-b9a4-7b1e15fec6db'
   AND NOT EXISTS (SELECT 1 FROM routine_action a WHERE a.routine_cid = r.routine_cid);

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel)
SELECT r.routine_cid, 1, 'notify',
       '{"channels":["app_notification","email"],"message":"The server is running too hot. Open the System Monitor to see which part.","audience":["role:admin"]}',
       0, 'continue', 1, 0
  FROM routine r
 WHERE r.routine_cid = 'Rout.e57c4152-ca2e-4aa9-89cd-f88476927a24'
   AND NOT EXISTS (SELECT 1 FROM routine_action a WHERE a.routine_cid = r.routine_cid);

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel)
SELECT r.routine_cid, 1, 'notify',
       '{"channels":["app_notification","email"],"message":"The server has cooled down.","audience":["role:admin"]}',
       0, 'continue', 1, 0
  FROM routine r
 WHERE r.routine_cid = 'Rout.f4b37abf-adb8-4c33-86d2-256f78c4f138'
   AND NOT EXISTS (SELECT 1 FROM routine_action a WHERE a.routine_cid = r.routine_cid);
