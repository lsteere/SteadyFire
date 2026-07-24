-- ============================================================================
-- 0007 — node.offline_acked_since (acknowledge an offline issue)
-- Hand-written schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- Generic: `ALTER TABLE ... ADD COLUMN ... text` is dialect-neutral, so this
-- one file runs on SQLite and PostgreSQL alike.
-- ============================================================================
--
-- Lets a user acknowledge a device's CURRENT offline episode so it drops off
-- the home page's "Current Issues" list, while the device card and detail page
-- keep showing offline until it actually recovers.
--
-- The value stored is the episode's offline_since timestamp (the moment of the
-- last node_status→offline transition, derived from event_log). An issue is
-- "acked" exactly when offline_acked_since equals the live offline_since, so the
-- ack is intrinsically scoped to one outage: if the node recovers and drops
-- again, the new episode carries a fresh offline_since that no longer matches,
-- and the issue re-surfaces on its own. NULL = not acknowledged.

ALTER TABLE node ADD COLUMN offline_acked_since text;

-- Authorize the new command. Every command fails closed without an authz_command
-- row (Commands.js), and 0002_seed is immutable, so the row ships here. 'self' is
-- the same capability the twin notification-inbox ack uses — any signed-in user
-- may dismiss an issue banner; it does not touch the device. A plain INSERT is
-- dialect-neutral and safe: 'device.ackOffline' is new, so no row can pre-exist.
INSERT INTO authz_command (command, capability) VALUES ('device.ackOffline', 'self');
