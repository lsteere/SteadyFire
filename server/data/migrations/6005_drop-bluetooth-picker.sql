-- ============================================================================
-- 6005 — Pairing through the browser's Bluetooth is gone       (schema v6.5)
-- Hand-written schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- bluetooth.picker told a browser what its Bluetooth list should ask for. The
-- helper app lists the devices itself, so the command no longer exists, and
-- its policy row would be reported as stale at every start. The other
-- bluetooth.* rows stay: the helper app uses them.

DELETE FROM authz_command WHERE command = 'bluetooth.picker';
