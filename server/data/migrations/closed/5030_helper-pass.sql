-- ============================================================================
-- 5030 — The SteadyFire Helper's pass                             (schema v5.30)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- bluetooth.helperPass  a one-pairing pass for the helper app on a phone
--
-- At device.manage, the same as the pairing it starts (design/
-- Bluetooth_Helper_Design.md H2). bluetooth.helperJoin has no row: it is public,
-- and the pass is its credential.

INSERT INTO authz_command (command, capability) VALUES ('bluetooth.helperPass', 'device.manage') ON CONFLICT DO NOTHING;
