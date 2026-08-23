-- ============================================================================
-- 2053 — a dropped command leaves the policy table       (schema v2.53)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The tail of 2043. That migration dropped `notification_channel` and deleted
-- the two handlers that read and wrote it, but authz_command still carried a
-- row for each — seeded by 2002 and never revisited. Commands.auditPolicy()
-- has said so on every boot since: "2 authz_command row(s) name commands that
-- no longer exist".
--
-- ★ THE AUDIT IS THE ONLY THING THAT NOTICED, AND THAT IS WHY IT EXISTS. A
-- stale policy row is inert — nothing dispatches to a handler that is not
-- registered, so neither row ever authorized anything — which is exactly what
-- makes it survive: it costs nothing until somebody re-mints the same command
-- name for a different purpose and inherits a capability decided for the old
-- one. The drift is cheap to carry and expensive to discover later.
--
-- ⚠ THE PAIR IS "a handler goes, its policy row goes", NOT "clean up
-- notification". Deleting by name, one row per removed command, is what keeps
-- this migration readable as the record of what 2043 left behind; a broader
-- sweep over "rows with no handler" belongs to the audit, which already runs
-- every boot and has no schema to change.
DELETE FROM authz_command WHERE command = 'notification.channel.list';
DELETE FROM authz_command WHERE command = 'notification.channel.set';
