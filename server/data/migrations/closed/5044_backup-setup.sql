-- ============================================================================
-- 5044 — Setting up bootable backups from the app                  (schema v5.44)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Set up backups, on the Backup card, runs deploy/setup-backup.sh through a
-- root-owned unit (App.Backup.setUp). It installs the tool that erases disks
-- and the permission to run it: system.admin, like the other backup commands.

INSERT INTO authz_command (command, capability) VALUES ('system.backupSetUp', 'system.admin') ON CONFLICT DO NOTHING;
