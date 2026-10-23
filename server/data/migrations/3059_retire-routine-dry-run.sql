-- ============================================================================
-- 3059 — retire routine.dryRun   (schema v3.59)
-- No client sent it: the list page threaded a dryRun flag that no button ever
-- set. What it did was log "[DRY RUN] Would …" lines to the server log while
-- skipping every send — the part where a routine actually fails — and every
-- step handler had to remember to skip, or a "dry" run operated real devices.
-- The handler and the dry_run context flag are gone, so its policy row goes
-- too, or auditPolicy() reports stale policy on every boot.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

DELETE FROM authz_command WHERE command = 'routine.dryRun';
