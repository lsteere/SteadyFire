-- ============================================================================
-- 3013 — stop a running routine   (schema v3.13)
-- routine.stop ends a run that is still going, with the chain it belongs to.
-- A run stuck on a step that never answered (a Play queued behind a siren that
-- was silenced, found 2026-09-28) held its routine "already running" until the
-- server restarted, with nothing in the app able to clear it.
--
-- Gated like routine.run: whoever may start a run may stop one.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'routine.stop', 'routine.run'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'routine.stop');
