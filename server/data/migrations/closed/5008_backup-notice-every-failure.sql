-- ============================================================================
-- 5008 — "Backups Not Working" fires on every failed scheduled backup   (schema v5.8)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- It used to fire once, on the backup subsystem's health transition: after two
-- failed scheduled runs (or two missed ones), and then not again until a good
-- one. Backup.js now sends it after EVERY failed scheduled run, with the reason
-- as {message}, and the health transition sends nothing. A run started by hand
-- sends nothing. Only text a person has not edited is replaced.

UPDATE routine
   SET description = 'Fires each time a scheduled backup fails, including when the backup disk is not attached or the server was not running at the scheduled time. Backups started by hand do not fire it. Open System Monitor → Backup to see why.'
 WHERE system_key = 'backup.unreachable'
   AND description = 'Fires once when there has been no good bootable backup for 3 days (backup.overdue_days in the server config), or the last two scheduled backups both failed. Open System Monitor → Backup to see why.';

UPDATE routine_action
   SET message = 'A scheduled backup failed. {message} Open System Monitor → Backup to see why.'
 WHERE action_type = 'notify'
   AND message = 'Backups have stopped working. Open System Monitor → Backup to see why.'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'backup.unreachable');
