-- ============================================================================
-- 3021 — map the mesh   (schema v3.21)
-- system.meshTopology walks a protocol's mesh (Thread, through the local border
-- router) and returns every link with its signal strength, for the System
-- Monitor's Mesh card.
--
-- Gated on `read`, like system.status: anybody may look. It changes nothing,
-- and the point is that whoever is standing next to a flaky lock can see why.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'system.meshTopology', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.meshTopology');
