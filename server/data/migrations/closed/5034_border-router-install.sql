-- ============================================================================
-- 5034 — Install the border router from the app                (schema v5.34)
-- Hand-written migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The Thread card's Install border router (design/Network_Radio_Design.md
-- D19), where none is installed. It changes the machine's networking (IPv6
-- forwarding, router adverts, firewall rules), so admin's, like
-- network.setRadio. Its progress rides on network.getAll.

INSERT INTO authz_command (command, capability) VALUES ('network.installBorderRouter', 'system.admin') ON CONFLICT DO NOTHING;
