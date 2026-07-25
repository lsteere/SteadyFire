-- ============================================================================
-- 0009 — authorize the targeted discovery-commission command (Phase 1b)
-- Hand-written schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- Generic: plain INSERT into authz_command is dialect-neutral, so this one file
-- runs on SQLite and PostgreSQL alike.
-- ============================================================================
--
-- Phase 1b adds 'discovery.commission': pair a waiting device by id, targeting it
-- via the advertisement's long discriminator (App.Discovery → adapter). It IS
-- commissioning, so it is gated at 'device.manage' — the same capability
-- matter.commission and the other discovery commands (0008) use. Every command
-- fails closed without an authz_command row (Commands.js), and 0002_seed /
-- 0008 are immutable, so the row ships here. A plain INSERT is safe because
-- 'discovery.commission' is new, so no row can pre-exist.

INSERT INTO authz_command (command, capability) VALUES ('discovery.commission', 'device.manage');
