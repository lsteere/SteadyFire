-- ============================================================================
-- 3026 — the System Monitor gets its own page   (schema v3.26)
-- system.info returns what this server is — version, schema, update notice,
-- source repo — for the System card, which moved off Server Config onto the
-- System Monitor page. Those fields used to ride system.config.get, which is
-- admin-only; the page is open to anyone who can see the Monitor.
--
-- Gated on `read`, like system.status: it changes nothing, and the AGPL s13
-- source link is owed to every remote user.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'system.info', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.info');
