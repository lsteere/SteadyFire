-- ============================================================================
-- 4014 — credential rows record the person   (schema v4.14)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Write your INSERT / UPDATE / DELETE statements below.
-- Keep it idempotent where practical so re-applying is safe
-- (UPDATE ... WHERE, or INSERT ... ON CONFLICT DO UPDATE/NOTHING).
--
-- An access-code add, change or remove wrote the person's user id into
-- event_log.initiated_by, a column that holds an ORIGIN ('ui', 'device',
-- 'watch'…). Every such row logged "Unregistered initiated_by" and read on the
-- timeline as an unknown origin with nobody named. The server now records these
-- the way every app command does: initiated_by 'ui', the person in metadata.by
-- as { user_id, name } (actingPerson). This rewrites the rows already written.
--
-- The name is actingPerson's rule: display name, else email. An account since
-- deleted keeps its user id under `by` with no name, which the timeline reads
-- as the app with nobody named.

UPDATE event_log
   SET metadata = json_set(
           COALESCE(metadata, '{}'),
           '$.by',
           json_object(
               'user_id', initiated_by,
               'name', (SELECT COALESCE(NULLIF(display_name, ''), NULLIF(email, ''))
                          FROM user_account
                         WHERE user_account.user_id = event_log.initiated_by))),
       initiated_by = 'ui'
 WHERE initiated_by LIKE 'User.%'
   AND event_type = 'command';
