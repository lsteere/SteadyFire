-- ============================================================================
-- 2049 — a curve is authored, not run   (schema v2.49)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The five curve.* commands sat on 'routine.run', which the `user` role holds,
-- while every other time-role command — watch.* (Do) and schedule_allow.*
-- (Allow) — sits on 'watch.author', which only admin holds. So the same page
-- offered three kinds of time behaviour under two different rules: a plain user
-- could create, edit and DELETE a curve that admin-authored schedules depend on,
-- but could not see a Do or an Allow at all.
--
-- Authoring a curve is authoring, not running. Re-pointed to 'watch.author' so
-- one rule covers all three. 2004 moved these the other way to capture what the
-- live box happened to have; this decides it instead.
--
-- authz_command is wholly system-owned (no user rows), so this is a policy
-- change, not a data loss. Idempotent.
UPDATE authz_command SET capability = 'watch.author'
 WHERE command IN ('curve.create', 'curve.delete', 'curve.get', 'curve.getAll', 'curve.update')
   AND capability = 'routine.run';
