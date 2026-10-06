-- ============================================================================
-- 3033 — bootable backups to a removable disk   (schema v3.33)
-- design/Backup_Design.md. Five commands, one row each, so a role can be given
-- backup STATUS without being able to erase a disk (system.backupAdopt does).
-- All system.admin for now; without these rows they would still fail closed to
-- system.admin, but auditPolicy() reports an unlisted command every boot.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'system.backupStatus', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.backupStatus');

INSERT INTO authz_command (command, capability)
SELECT 'system.backupDisks', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.backupDisks');

INSERT INTO authz_command (command, capability)
SELECT 'system.backupAdopt', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.backupAdopt');

INSERT INTO authz_command (command, capability)
SELECT 'system.backupForget', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.backupForget');

INSERT INTO authz_command (command, capability)
SELECT 'system.backupNow', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.backupNow');
