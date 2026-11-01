-- ============================================================================
-- 4008 — a list or struct is never a log row   (schema v4.8)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- log_changes defaults to 1, so every list and struct attribute in the catalog
-- was logged, and event_log holds text: a Thread NeighborTable or RouteTable
-- change was written as "[object Object],[object Object]", once per radio
-- wobble. Event.js no longer logs a complex value whatever the flag says; this
-- makes the catalog say the same, and deletes the rows already written.
--
-- A complex attribute cannot be watched, so none of these rows caused anything.

UPDATE attribute_dict SET log_changes = 0 WHERE value_category = 'complex';

DELETE FROM event_log
 WHERE event_type = 'attribute_change'
   AND EXISTS (
       SELECT 1 FROM attribute_dict a
        WHERE a.value_category = 'complex'
          AND event_log.target_cid LIKE a.protocol || '.%.%.%.' || a.cluster_id || '.' || a.attribute_id);
