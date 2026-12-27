-- ============================================================================
-- 5033 — Move all devices onto the chosen Thread network      (schema v5.33)
-- Hand-written migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The Thread card's Move all (design/Network_Radio_Design.md D20): every
-- device on another network moved onto the chosen one, one at a time.
--
-- network.moveAll      start it: device.manage, like node.moveNetwork, since
--                      it is that move made for each device in turn
-- network.stopMoveAll  stop it after the device being moved now

INSERT INTO authz_command (command, capability) VALUES ('network.moveAll',     'device.manage') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('network.stopMoveAll', 'device.manage') ON CONFLICT DO NOTHING;
