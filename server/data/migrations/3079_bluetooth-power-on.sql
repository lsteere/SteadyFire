-- ============================================================================
-- 3079 — Server Config can switch the Bluetooth radio on   (schema v3.79)
-- A new Pi can arrive with its Bluetooth radio off, and pairing a new Matter
-- device needs it. system.bt.powerOn lifts rfkill's software switch and powers
-- the chosen radio up; admin-only, like the adapter choice beside it.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'system.bt.powerOn', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.bt.powerOn');
