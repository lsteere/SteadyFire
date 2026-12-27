-- ============================================================================
-- 5028 — Pairing through the phone's Bluetooth                    (schema v5.28)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- bluetooth.picker      what the phone's Bluetooth list asks for, for a code
-- bluetooth.relayAnswer the phone's answer to one relay request
-- bluetooth.relayEvent  what the device sent, or that it went away
--
-- All three at device.manage, the same as the pairing they serve
-- (design/Phone_Bluetooth_Design.md D4).

INSERT INTO authz_command (command, capability) VALUES ('bluetooth.picker',      'device.manage') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('bluetooth.relayAnswer', 'device.manage') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('bluetooth.relayEvent',  'device.manage') ON CONFLICT DO NOTHING;
