-- ============================================================================
-- 5011 — Start a Thread network on our own border router          (schema v5.11)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- network.start: a border router set up by deploy/setup-otbr.sh runs no
-- network, and the Thread card starts one. It creates a network key, so it is
-- admin's, like network.select and network.switchBorderRouter beside it.

INSERT INTO authz_command (command, capability) VALUES ('network.start', 'system.admin') ON CONFLICT DO NOTHING;
