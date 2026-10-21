-- ============================================================================
-- 3052 — a kit that can only be pressed has a toggle   (schema v3.52)
-- design/Kit_Types_Design.md
--
-- kit.operate: the Garage Door kit's one toggle — the opener pressed, refused
-- while the door's state is unknown, and proven by the door sensor reaching the
-- other state. The same capability as switching any service (cluster.toggle).
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'kit.operate', 'device.control'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'kit.operate');
