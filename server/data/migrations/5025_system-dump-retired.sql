-- ============================================================================
-- 5025 — system.dump is retired                                   (schema v5.25)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Nothing sent it, and it could only ever describe Matter's fabric — with every
-- other protocol's devices listed under it. Its handler is gone; without this
-- row going too, auditPolicy() reports stale policy every boot.

DELETE FROM authz_command WHERE command = 'system.dump';
