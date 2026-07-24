-- ============================================================================
-- 0008 — authorize the commissionable-discovery commands
-- Hand-written schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- Generic: plain INSERT into authz_command is dialect-neutral, so this one file
-- runs on SQLite and PostgreSQL alike.
-- ============================================================================
--
-- Every command fails closed without an authz_command row (Commands.js), and
-- 0002_seed is immutable, so the rows for the new App.Discovery surface ship
-- here. Both are gated at 'device.manage' — the same capability matter.commission
-- and node.remove use: a pairable device in the house is device-management, not
-- something to expose to every account tier. Plain INSERTs are safe because
-- 'discovery.list'/'discovery.dismiss' are new, so no row can pre-exist.

INSERT INTO authz_command (command, capability) VALUES ('discovery.list', 'device.manage');
INSERT INTO authz_command (command, capability) VALUES ('discovery.dismiss', 'device.manage');
