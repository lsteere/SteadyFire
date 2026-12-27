-- ============================================================================
-- 5026 — Pairing by code and onboarding Wi-Fi name no protocol    (schema v5.26)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- matter.commission  → pairing.withCode   the protocol that recognises the
--                                         code pairs it
-- matter.setWifi     → network.setWifi    { protocol } names who holds it
--
-- Same capabilities as before: pairing is device.manage, the house's Wi-Fi
-- password is system.admin's.

INSERT INTO authz_command (command, capability) VALUES ('pairing.withCode', 'device.manage') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('network.setWifi',  'system.admin')  ON CONFLICT DO NOTHING;

DELETE FROM authz_command WHERE command IN ('matter.commission', 'matter.setWifi');
