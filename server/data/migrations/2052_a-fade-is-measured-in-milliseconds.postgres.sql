-- ============================================================================
-- 2052 — a fade is measured in milliseconds                 (schema v2.52)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- PostgreSQL variant of the SQLite migration of the same number — see it for
-- why the rows move. Same rewrite, spelled in jsonb.
-- ============================================================================

UPDATE routine_action
   SET params = ((params::jsonb - 'TransitionTime')
                 || jsonb_build_object('transition_ms',
                        ((params::jsonb ->> 'TransitionTime')::numeric * 100)))::text
 WHERE action_type = 'command'
   AND params IS NOT NULL
   AND params::jsonb ? 'TransitionTime';
