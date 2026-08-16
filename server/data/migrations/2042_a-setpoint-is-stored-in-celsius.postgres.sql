-- ============================================================================
-- 2042 — a setpoint is stored in Celsius                   (schema v2.42)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The PostgreSQL half of 2042. See the .sqlite.sql file beside this one for why
-- a stored temperature has to move to Celsius, and why a value above 40 is the
-- only available evidence that it was typed in Fahrenheit.
--
-- This file exists because JSON surgery has no portable spelling: jsonb_set
-- takes a path array and needs its replacement built as a jsonb scalar, where
-- SQLite's json_set takes a value directly.

UPDATE routine_action
   SET params = jsonb_set(
           params::jsonb, '{value}',
           to_jsonb(ROUND((((params::jsonb ->> 'value')::numeric - 32) * 5 / 9), 4))
       )::text
 WHERE action_type = 'write_attribute'
   AND jsonb_typeof(params::jsonb -> 'value') = 'number'
   AND (params::jsonb ->> 'value')::numeric > 40
   AND EXISTS (
           SELECT 1 FROM attribute_dict ad
            WHERE ad.type = 'temperature'
              AND ad.attribute_id = (routine_action.params::jsonb ->> 'attribute_id')::integer
              AND routine_action.target_cid LIKE '%.' || ad.cluster_id
       );

UPDATE action
   SET params = jsonb_set(
           params::jsonb, '{value}',
           to_jsonb(ROUND((((params::jsonb ->> 'value')::numeric - 32) * 5 / 9), 4))
       )::text
 WHERE jsonb_typeof(params::jsonb -> 'value') = 'number'
   AND (params::jsonb ->> 'value')::numeric > 40
   AND EXISTS (
           SELECT 1
             FROM routine_action ra
             JOIN attribute_dict ad
               ON ad.type = 'temperature'
              AND ad.attribute_id = (ra.params::jsonb ->> 'attribute_id')::integer
              AND ra.target_cid LIKE '%.' || ad.cluster_id
            WHERE ra.routine_cid = action.action_cid
              AND ra.action_type = 'write_attribute'
              AND ra.params::jsonb ->> 'value' = '?'
       );
