-- ============================================================================
-- 2004 — capture curated authz   (schema v2.4)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The five curve.* commands were re-pointed from the 'watch.author' capability
-- to 'routine.run' on the live box, and the change was never written as a
-- migration — so it existed on exactly one machine. Every fresh install would
-- have gated curve editing behind the wrong capability.
--
-- authz_command is wholly system-owned (no user rows), so the live values are
-- simply the current product policy and ship as-is. Idempotent: a box that
-- already carries them updates nothing.
UPDATE authz_command SET capability = 'routine.run'
 WHERE command IN ('curve.create', 'curve.delete', 'curve.get', 'curve.getAll', 'curve.update')
   AND capability = 'watch.author';
