-- ============================================================================
-- 3074 — a step's arguments are rows, and params holds nothing  (schema v3.74)
-- A Control step's command arguments, a Tell Someone step's Play arguments, a
-- write's attribute and value, a Repeat's count and a Stop with error's
-- sentence were JSON inside params. A value lost its type there (72 vs "72"),
-- and the "?" machinery had to scan text to find a question.
--
--   routine_action_arg          one row per argument, typed: value_type
--                               number / string / boolean / null / mark. An
--                               object argument (a Color's hue and saturation)
--                               is one row per `part` (D7).
--   routine_action.attribute_id    a write's attribute
--   routine_action.repeat_times / repeat_seconds    a Repeat's count
--   routine_action.message      now a Stop with error's sentence too
--
-- params is emptied for every step whose JSON this can move. A value nested
-- deeper than one object (none measured), or unreadable JSON, stays in params
-- where nothing reads it, rather than being dropped. Phase 3 of
-- design/Json_Params_Removal_Design.md.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE routine_action ADD COLUMN attribute_id   integer;
ALTER TABLE routine_action ADD COLUMN repeat_times   integer;
ALTER TABLE routine_action ADD COLUMN repeat_seconds integer;

CREATE TABLE routine_action_arg (
    routine_cid      text    NOT NULL,
    execution_order  integer NOT NULL,
    seq              integer NOT NULL,
    name             text    NOT NULL,
    part             text,
    value            text,
    value_type       text    NOT NULL,
    CONSTRAINT routine_action_arg_pkey PRIMARY KEY (routine_cid, execution_order, seq),
    CONSTRAINT routine_action_arg_value_type_check
        CHECK (value_type IN ('number', 'string', 'boolean', 'null', 'mark'))
);

-- ---- Arguments -----------------------------------------------------------------
-- A write_attribute's only argument is its `value`; its attribute is a column.

INSERT INTO routine_action_arg (routine_cid, execution_order, seq, name, part, value, value_type)
SELECT routine_cid, execution_order,
       ROW_NUMBER() OVER (PARTITION BY routine_cid, execution_order ORDER BY name, part NULLS FIRST),
       name, part, value, value_type
  FROM (
        SELECT ra.routine_cid, ra.execution_order, j.key AS name, NULL::text AS part,
               j.value #>> '{}' AS value,
               CASE jsonb_typeof(j.value)
                    WHEN 'string'  THEN CASE WHEN j.value #>> '{}' = '?' THEN 'mark' ELSE 'string' END
                    WHEN 'number'  THEN 'number'
                    WHEN 'null'    THEN 'null' ELSE 'boolean' END AS value_type
          FROM routine_action ra
         CROSS JOIN LATERAL jsonb_each(COALESCE(
                CASE WHEN ra.params LIKE '{%' THEN ra.params::jsonb END, '{}'::jsonb)) AS j(key, value)
         WHERE ra.action_type IN ('command', 'notify', 'write_attribute')
           AND (ra.action_type <> 'write_attribute' OR j.key = 'value')
           AND jsonb_typeof(j.value) IN ('number', 'string', 'boolean', 'null')
        UNION ALL
        SELECT ra.routine_cid, ra.execution_order, j.key, k.key,
               k.value #>> '{}',
               CASE jsonb_typeof(k.value)
                    WHEN 'string'  THEN CASE WHEN k.value #>> '{}' = '?' THEN 'mark' ELSE 'string' END
                    WHEN 'number'  THEN 'number'
                    WHEN 'null'    THEN 'null' ELSE 'boolean' END
          FROM routine_action ra
         CROSS JOIN LATERAL jsonb_each(COALESCE(
                CASE WHEN ra.params LIKE '{%' THEN ra.params::jsonb END, '{}'::jsonb)) AS j(key, value)
         CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(j.value) = 'object'
                                            THEN j.value ELSE '{}'::jsonb END) AS k(key, value)
         WHERE ra.action_type IN ('command', 'notify')
           AND NOT EXISTS (SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(j.value) = 'object'
                                                         THEN j.value ELSE '{}'::jsonb END) x
                            WHERE jsonb_typeof(x.value) IN ('array', 'object'))
       ) AS moved;

-- ---- Fixed fields ----------------------------------------------------------------

UPDATE routine_action
   SET attribute_id = (params::jsonb ->> 'attribute_id')::numeric::integer
 WHERE action_type = 'write_attribute'
   AND (CASE WHEN params LIKE '{%' THEN jsonb_typeof(params::jsonb -> 'attribute_id') END) = 'number';

UPDATE routine_action
   SET repeat_times   = CASE WHEN jsonb_typeof(params::jsonb -> 'times')   = 'number'
                             THEN (params::jsonb ->> 'times')::numeric::integer END,
       repeat_seconds = CASE WHEN jsonb_typeof(params::jsonb -> 'seconds') = 'number'
                             THEN (params::jsonb ->> 'seconds')::numeric::integer END
 WHERE action_type = 'repeat'
   AND params LIKE '{%';

UPDATE routine_action
   SET message = params::jsonb ->> 'message'
 WHERE action_type = 'stop_with_error'
   AND (CASE WHEN params LIKE '{%' THEN jsonb_typeof(params::jsonb -> 'message') END) = 'string';

-- ---- params is empty wherever everything moved -----------------------------------

UPDATE routine_action
   SET params = NULL
 WHERE params LIKE '{%'
   AND NOT (action_type IN ('command', 'notify') AND EXISTS (
            SELECT 1 FROM jsonb_each(CASE WHEN routine_action.params LIKE '{%'
                                          THEN routine_action.params::jsonb ELSE '{}'::jsonb END) j
             WHERE jsonb_typeof(j.value) = 'array'
                OR EXISTS (SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(j.value) = 'object'
                                                         THEN j.value ELSE '{}'::jsonb END) x
                            WHERE jsonb_typeof(x.value) IN ('array', 'object'))));
