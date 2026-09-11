-- ============================================================================
-- 2095 — three ways to edit a watch nobody used               (schema v2.95)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- `watch.source.add`, `watch.source.delete` and `watch.source.reorder` are
-- gone. ★ NOTHING SENT THEM: the watch editor saves its whole source list
-- through watch.update, and no other surface edits sources.
--
-- ★★ Each one disagreed with watch.update about the one thing it did. `add`
-- numbered a new source COUNT(*)+1, which collides after any gap; `reorder`
-- matched rows by evaluation_order, so two rows sharing a number moved together;
-- `delete` bypassed the rule that an event source is only rewritten by a caller
-- that states its conditions. A dormant second writer is the copy that nobody
-- fixes when the first one is fixed — which is how two "1:" lines reached a
-- watch through watch.update in the first place.
--
-- Removing the handlers without removing these rows would leave Commands
-- .auditPolicy() reporting stale policy commands at every boot (see 2089, 2092).
DELETE FROM "authz_command" WHERE "command" IN
    ('watch.source.add', 'watch.source.delete', 'watch.source.reorder');
