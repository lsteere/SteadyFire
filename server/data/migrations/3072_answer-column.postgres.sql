-- ============================================================================
-- 3072 — a caller's answer is a column                       (schema v3.72)
-- A link (a watch's, a Do schedule's or a mode's) and a Run Routine step
-- answered a routine's "?" inside params, as {"value": …}. When the question
-- was WHICH MODE, that answer was a mode cid nothing could see: deleting the
-- mode warned about nothing, and its Used By did not list the link.
--
--   answer, answer_type   on action and routine_action. answer_type says how
--                  to read the text: number / string / boolean / mark (a Run
--                  Routine step passing its own "?" down). Phase 1 of
--                  design/Json_Params_Removal_Design.md.
--
-- Only a scalar answer moves. An object answer (none measured) stays in params
-- where nothing reads it, rather than being dropped.
-- Measured 2026-10-25: no answers here; 8 links on the remote Pi, 4 of them
-- naming a mode.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE action         ADD COLUMN answer      text;
ALTER TABLE action         ADD COLUMN answer_type text;
ALTER TABLE routine_action ADD COLUMN answer      text;
ALTER TABLE routine_action ADD COLUMN answer_type text;

-- ---- A link's answer ---------------------------------------------------------

UPDATE action
   SET answer      = params::jsonb ->> 'value',
       answer_type = CASE jsonb_typeof(params::jsonb -> 'value')
                         WHEN 'string'  THEN CASE WHEN params::jsonb ->> 'value' = '?'
                                                  THEN 'mark' ELSE 'string' END
                         WHEN 'boolean' THEN 'boolean'
                         ELSE 'number' END,
       params      = NULLIF((params::jsonb - 'value')::text, '{}')
 WHERE (CASE WHEN params LIKE '{%' THEN jsonb_typeof(params::jsonb -> 'value') END)
       IN ('number', 'string', 'boolean');

-- ---- A Run Routine step's answer ---------------------------------------------

UPDATE routine_action
   SET answer      = params::jsonb ->> 'value',
       answer_type = CASE jsonb_typeof(params::jsonb -> 'value')
                         WHEN 'string'  THEN CASE WHEN params::jsonb ->> 'value' = '?'
                                                  THEN 'mark' ELSE 'string' END
                         WHEN 'boolean' THEN 'boolean'
                         ELSE 'number' END,
       params      = NULLIF((params::jsonb - 'value')::text, '{}')
 WHERE action_type = 'run_routine'
   AND (CASE WHEN params LIKE '{%' THEN jsonb_typeof(params::jsonb -> 'value') END)
       IN ('number', 'string', 'boolean');
