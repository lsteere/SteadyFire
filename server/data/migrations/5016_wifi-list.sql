-- ============================================================================
-- 5016 — list the WiFi networks this server hears                (schema v5.16)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- system.wifi.list: the picklist beside the network name on the Matter card's
-- Wi-Fi Credentials. It names the neighbours' networks as well as the house's,
-- so it is admin's, like matter.setWifi, the save it fills in.

INSERT INTO authz_command (command, capability) VALUES ('system.wifi.list', 'system.admin') ON CONFLICT DO NOTHING;
