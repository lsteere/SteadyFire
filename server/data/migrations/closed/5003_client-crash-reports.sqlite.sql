-- ============================================================================
-- 5003 — a client crash reaches the server's log   (schema v5.3)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- system.clientError writes a crash from any signed-in person's app into
-- system_log, where a bug report can find it. 'self': every person's own app
-- reports its own crashes; the AI identity has no app to crash.

INSERT OR IGNORE INTO authz_command (command, capability) VALUES ('system.clientError', 'self');
