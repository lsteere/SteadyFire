-- ============================================================================
-- 5038 — Dismiss "devices on another network" on Home          (schema v5.38)
-- Hand-written migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Home's notice of this server's devices on a Thread network other than the
-- one it selected can be acknowledged (user, 2026-12-10): a person who keeps
-- them there on purpose is not reminded again. The Thread badge's "!" stays,
-- by decision, as the quiet reminder.
--
-- node.network_acked  the network the device was on when it was acknowledged
--                     (its network id). Home leaves it out while it is still
--                     there; on any other network that is not the selected
--                     one, it is reported again. NULL = never acknowledged.
--
-- device.ackNetwork   device.manage, like Move: where devices live is the
--                     house's decision, not one person's "seen it"

ALTER TABLE node ADD COLUMN network_acked text;

INSERT INTO authz_command (command, capability) VALUES ('device.ackNetwork', 'device.manage') ON CONFLICT DO NOTHING;
