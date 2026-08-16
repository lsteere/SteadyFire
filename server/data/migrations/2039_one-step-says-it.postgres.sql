-- ============================================================================
-- 2039 — one step says it                                 (schema v2.39)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The PostgreSQL half of 2039. See the .sqlite.sql file beside this one for all
-- of the reasoning — why the pair was already a pair, why adjacency is the fold
-- test, why a Play that speaks its own words keeps its own step, and why
-- routine.message_template is blanked rather than dropped. This file exists only
-- because JSON surgery has no portable spelling.
--
-- jsonb's `||` merges objects (later key wins), which covers both the SQLite
-- json_insert and json_set spellings; appending to the channels array needs
-- jsonb_set with the array concatenated onto itself.

-- ── 1. The sentence becomes the announcement's own ──────────────────────────
UPDATE routine_action
   SET params = (
           COALESCE(NULLIF(trim(params), ''), '{}')::jsonb
           || jsonb_build_object('message',
                COALESCE((SELECT r.message_template FROM routine r
                           WHERE r.routine_cid = routine_action.routine_cid), ''))
       )::text
 WHERE action_type = 'notify';

-- ── 2. The audience becomes one list ────────────────────────────────────────
UPDATE routine_action
   SET params = (
           params::jsonb
           || jsonb_build_object('audience', jsonb_build_array(
                CASE params::jsonb->>'target_users'
                    WHEN 'role'     THEN 'role:' || COALESCE(params::jsonb->>'target_role', '')
                    WHEN 'specific' THEN 'user:' || COALESCE(params::jsonb->>'user_id', '')
                    ELSE 'all'
                END))
       )::text
 WHERE action_type = 'notify'
   AND params::jsonb->>'channels' LIKE '%email%';

-- ── 3. The adjacent Play folds in ───────────────────────────────────────────
UPDATE routine_action
   SET params = (
           params::jsonb
           || jsonb_build_object(
                'annunciator_cid',
                (SELECT p.target_cid FROM routine_action p
                  WHERE p.routine_cid = routine_action.routine_cid
                    AND p.execution_order = routine_action.execution_order + 1),
                'play',
                COALESCE((SELECT p.params::jsonb FROM routine_action p
                           WHERE p.routine_cid = routine_action.routine_cid
                             AND p.execution_order = routine_action.execution_order + 1),
                         '{}'::jsonb))
       )::text,
       is_parallel = 0
 WHERE action_type = 'notify'
   AND EXISTS (SELECT 1 FROM routine_action p
                WHERE p.routine_cid = routine_action.routine_cid
                  AND p.execution_order = routine_action.execution_order + 1
                  AND p.action_type = 'command' AND p.command = 'Play'
                  AND (p.params::jsonb->>'Message' IS NULL
                    OR p.params::jsonb->>'Message' = '{message}'));

UPDATE routine_action
   SET params = jsonb_set(params::jsonb, '{channels}',
                          (params::jsonb->'channels') || to_jsonb('sound'::text))::text
 WHERE action_type = 'notify'
   AND params::jsonb#>>'{play,Sound}' IS NOT NULL
   AND params::jsonb#>>'{play,Sound}' <> '';

UPDATE routine_action
   SET params = jsonb_set(params::jsonb, '{channels}',
                          (params::jsonb->'channels') || to_jsonb('tts'::text))::text
 WHERE action_type = 'notify'
   AND params::jsonb#>>'{play,Message}' IS NOT NULL;

-- ── 4. The folded rows go ───────────────────────────────────────────────────
DELETE FROM routine_action
 WHERE action_type = 'command' AND command = 'Play'
   AND EXISTS (SELECT 1 FROM routine_action n
                WHERE n.routine_cid = routine_action.routine_cid
                  AND n.action_type = 'notify'
                  AND n.execution_order = routine_action.execution_order - 1
                  AND n.params::jsonb->>'annunciator_cid' IS NOT NULL);

-- ── 5. Close the gaps the deletions left ────────────────────────────────────
UPDATE routine_action
   SET execution_order = (SELECT count(*) FROM routine_action b
                           WHERE b.routine_cid = routine_action.routine_cid
                             AND b.execution_order <= routine_action.execution_order);

-- ── 6. The routine stops holding a sentence ─────────────────────────────────
UPDATE routine SET message_template = '' WHERE message_template IS NOT NULL;
