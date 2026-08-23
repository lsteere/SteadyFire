-- ============================================================================
-- 2060 — a code can be changed without being replaced    (schema v2.60)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Changing the PIN on an existing access code, keeping its slot and its name.
--
-- device.manage, like the other three: changing a code is issuing one to
-- whoever now knows it. That it replaces rather than creates makes no
-- difference to who should be allowed to do it.
--
-- A handler with no row here fails closed and is hidden from every role, which
-- Commands.auditPolicy() reports on each boot.
INSERT INTO authz_command (command, capability) VALUES ('credential.changePin', 'device.manage');
