-- ============================================================================
-- 5046 — Remove a device from another app                      (schema v5.46)
-- Hand-written migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Device Settings › Share with another app: Remove beside each app the device
-- is in (user, 2026-12-22), which frees the place that app held. device.manage,
-- like sharing it (5037) and node.remove.

INSERT INTO authz_command (command, capability) VALUES ('node.removeFromApp', 'device.manage') ON CONFLICT DO NOTHING;
