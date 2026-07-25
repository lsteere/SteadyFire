-- ============================================================================
-- 0010 — node.commission_acked_at (acknowledge a newly-commissioned device)
-- Hand-written schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- Generic: ALTER ADD COLUMN, a COALESCE UPDATE, and a plain INSERT are all
-- dialect-neutral, so this one file runs on SQLite and PostgreSQL alike.
-- ============================================================================
--
-- A freshly-commissioned device lands in the home page's "Newly Commissioned
-- Devices" section so the user can name it and set its location without hunting
-- through the full device list. It stays there until acknowledged.
--
-- A node is "newly commissioned" exactly when commission_acked_at IS NULL. The
-- node INSERT (Node.js) does not set this column, so every future commission
-- arrives NULL = new; the ack command stamps it. Existing nodes are backfilled
-- to their own date_commissioned (long past) so only FUTURE commissions surface
-- — COALESCE guards the rare node with no commission date.

ALTER TABLE node ADD COLUMN commission_acked_at text;

UPDATE node SET commission_acked_at = COALESCE(date_commissioned, '1970-01-01T00:00:00.000Z');

-- Authorize the ack command. Every command fails closed without an authz_command
-- row (Commands.js), and 0002_seed is immutable, so the row ships here. Gated at
-- 'device.manage' — the same capability commissioning itself uses (matter.commission,
-- discovery.commission): acknowledging clears the device from EVERYONE's setup
-- queue, so only setup-capable accounts should do it. A plain INSERT is safe:
-- 'device.ackCommission' is new, so no row can pre-exist.
INSERT INTO authz_command (command, capability) VALUES ('device.ackCommission', 'device.manage');
