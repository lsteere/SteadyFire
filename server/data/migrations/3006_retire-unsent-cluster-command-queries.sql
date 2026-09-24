-- ============================================================================
-- 3006 — retire the unsent cluster command queries   (schema v3.6)
-- cluster.getCommands and cluster.getEndpointCommands had no sender: the
-- routine action picker (routine.getEndpointActions) replaced both. Their
-- handlers are gone, so their policy rows go too, or auditPolicy() reports
-- stale policy on every boot.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

DELETE FROM authz_command
 WHERE command IN ('cluster.getCommands', 'cluster.getEndpointCommands');
