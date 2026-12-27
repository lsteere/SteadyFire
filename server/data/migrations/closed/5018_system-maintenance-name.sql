-- ============================================================================
-- 5018 — The notices name System Maintenance                     (schema v5.18)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The System Monitor page is System Maintenance now: it holds Backup,
-- Operating System Updates and Power as well as the status icons, which keep
-- the name System Monitor. The notices that send a person to the page say its
-- new name, and the OS updates ones say where their card went (it moved from
-- System Settings to System Maintenance; its switch is System Settings →
-- Features). Only text a person has not edited is replaced — the 5008 rule.

UPDATE routine_action
   SET message = 'A scheduled backup failed. {message} Open System Maintenance → Backup to see why.'
 WHERE action_type = 'notify'
   AND message = 'A scheduled backup failed. {message} Open System Monitor → Backup to see why.'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'backup.unreachable');

UPDATE routine_action
   SET message = 'The server is running low on memory. Open System Maintenance to see it.'
 WHERE action_type = 'notify'
   AND message = 'The server is running low on memory. Open the System Monitor to see it.'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'memory.unreachable');

UPDATE routine_action
   SET message = 'The server''s disk is almost full. Open System Maintenance to see how much is left.'
 WHERE action_type = 'notify'
   AND message = 'The server''s disk is almost full. Open the System Monitor to see how much is left.'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'disk.unreachable');

UPDATE routine_action
   SET message = 'The server is running too hot. Open System Maintenance to see which part.'
 WHERE action_type = 'notify'
   AND message = 'The server is running too hot. Open the System Monitor to see which part.'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'temperature.unreachable');

UPDATE routine_action
   SET message = 'The operating system''s updates could not be installed. {message} Open System Maintenance → Operating System Updates to see why.'
 WHERE action_type = 'notify'
   AND message = 'The operating system''s updates could not be installed. {message} Open System Settings → Operating System Updates to see why.'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'os_updates.unreachable');

UPDATE routine
   SET description = 'Fires each time a scheduled backup fails, including when the backup disk is not attached or the server was not running at the scheduled time. Backups started by hand do not fire it. Open System Maintenance → Backup to see why.'
 WHERE system_key = 'backup.unreachable'
   AND description = 'Fires each time a scheduled backup fails, including when the backup disk is not attached or the server was not running at the scheduled time. Backups started by hand do not fire it. Open System Monitor → Backup to see why.';

UPDATE routine
   SET description = 'Fires once when the server''s available memory stays under its limit — 10% unless changed under System Settings → Advanced → Health — for several health checks in a row. Open System Maintenance to see it.'
 WHERE system_key = 'memory.unreachable'
   AND description = 'Fires once when the server''s available memory stays under its limit — 10% unless changed under System Settings → Advanced → Health — for several health checks in a row. Open the System Monitor to see it.';

UPDATE routine
   SET description = 'Fires once when a temperature sensor on the server stays at or over its limit for several health checks in a row — the sensor''s own limit when it states one, otherwise 80 °C unless changed under System Settings → Advanced → Health. Open System Maintenance to see which part.'
 WHERE system_key = 'temperature.unreachable'
   AND description = 'Fires once when a temperature sensor on the server stays at or over its limit for several health checks in a row — the sensor''s own limit when it states one, otherwise 80 °C unless changed under System Settings → Advanced → Health. Open the System Monitor to see which part.';

UPDATE routine
   SET description = 'Fires each time a scheduled installation of the operating system''s updates fails. Updates installed by hand do not fire it. Open System Maintenance → Operating System Updates to see why.'
 WHERE system_key = 'os_updates.unreachable'
   AND description = 'Fires each time a scheduled installation of the operating system''s updates fails. Updates installed by hand do not fire it. Open System Settings → Operating System Updates to see why.';
