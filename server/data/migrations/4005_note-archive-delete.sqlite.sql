-- ============================================================================
-- 4005 — delete from the notes archive   (schema v4.5)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The Archived view can delete an archived card or an archived to-do item.
-- Both are reached only from the Notes page, under the same capability as the
-- rest of it.

INSERT OR IGNORE INTO "authz_command" ("command", "capability") VALUES ('note.deleteArchived', 'notes');
INSERT OR IGNORE INTO "authz_command" ("command", "capability") VALUES ('note.deleteArchivedItem', 'notes');
