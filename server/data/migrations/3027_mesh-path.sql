-- ============================================================================
-- 3027 — a mesh device's path   (schema v3.27)
-- node.getMeshPath returns the hops a mesh device's traffic takes to the
-- border router, each with its signal and the weakest one marked, for the
-- signal sheet on the device page. `refresh` walks the mesh first.
--
-- Gated on `read`, like system.meshTopology: it changes nothing, and the point
-- is that whoever is standing next to a flaky lock can see why.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'node.getMeshPath', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'node.getMeshPath');
