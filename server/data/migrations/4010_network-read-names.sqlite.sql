-- ============================================================================
-- 4010 — network reads take the read names   (schema v4.10)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- 4009's two reads were named network.list and network.credentialsGet. A read
-- is `<domain>.get…` here, and that is not only style: the editor-save scanner
-- (test/editorSaves.test.js) tells a read from a write by that name, and the
-- Thread card sits on an editor page.

UPDATE authz_command SET command = 'network.getAll'         WHERE command = 'network.list';
UPDATE authz_command SET command = 'network.getCredentials' WHERE command = 'network.credentialsGet';
