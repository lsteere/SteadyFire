-- ============================================================================
-- 5056 — Naming a backup disk                                    (schema v5.56)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A server can keep several backup disks, so each has a name a person gives it
-- (App.Backup.rename): system.admin, like the other backup commands.

INSERT INTO authz_command (command, capability) VALUES ('system.backupRename', 'system.admin') ON CONFLICT DO NOTHING;
