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
       ROW_NUMBER() OVER (PARTITION BY routine_cid, execution_order ORDER BY name, part),
       name, part, value, value_type
  FROM (
        SELECT ra.routine_cid, ra.execution_order, j.key AS name, NULL AS part,
               CASE j.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false'
                           WHEN 'null' THEN NULL ELSE CAST(j.value AS text) END AS value,
               CASE j.type WHEN 'text' THEN CASE WHEN j.value = '?' THEN 'mark' ELSE 'string' END
                           WHEN 'integer' THEN 'number' WHEN 'real' THEN 'number'
                           WHEN 'null' THEN 'null' ELSE 'boolean' END AS value_type
          FROM routine_action ra,
               json_each(CASE WHEN json_valid(ra.params)
                              THEN CASE WHEN json_type(ra.params) = 'object' THEN ra.params END END) j
         WHERE ra.action_type IN ('command', 'notify', 'write_attribute')
           AND (ra.action_type <> 'write_attribute' OR j.key = 'value')
           AND j.type IN ('integer', 'real', 'text', 'true', 'false', 'null')
        UNION ALL
        SELECT ra.routine_cid, ra.execution_order, j.key, k.key,
               CASE k.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false'
                           WHEN 'null' THEN NULL ELSE CAST(k.value AS text) END,
               CASE k.type WHEN 'text' THEN CASE WHEN k.value = '?' THEN 'mark' ELSE 'string' END
                           WHEN 'integer' THEN 'number' WHEN 'real' THEN 'number'
                           WHEN 'null' THEN 'null' ELSE 'boolean' END
          FROM routine_action ra,
               json_each(CASE WHEN json_valid(ra.params)
                              THEN CASE WHEN json_type(ra.params) = 'object' THEN ra.params END END) j,
               json_each(j.value) k
         WHERE ra.action_type IN ('command', 'notify')
           AND j.type = 'object'
           AND NOT EXISTS (SELECT 1 FROM json_each(j.value) x WHERE x.type IN ('array', 'object'))
       );

-- ---- Fixed fields ----------------------------------------------------------------

UPDATE routine_action
   SET attribute_id = CAST(json_extract(params, '$.attribute_id') AS integer)
 WHERE action_type = 'write_attribute'
   AND (CASE WHEN json_valid(params) THEN json_type(params, '$.attribute_id') END) IN ('integer', 'real');

UPDATE routine_action
   SET repeat_times   = CASE WHEN json_type(params, '$.times')   IN ('integer', 'real')
                             THEN CAST(json_extract(params, '$.times')   AS integer) END,
       repeat_seconds = CASE WHEN json_type(params, '$.seconds') IN ('integer', 'real')
                             THEN CAST(json_extract(params, '$.seconds') AS integer) END
 WHERE action_type = 'repeat'
   AND json_valid(params);

UPDATE routine_action
   SET message = json_extract(params, '$.message')
 WHERE action_type = 'stop_with_error'
   AND (CASE WHEN json_valid(params) THEN json_type(params, '$.message') END) = 'text';

-- ---- params is empty wherever everything moved -----------------------------------

UPDATE routine_action
   SET params = NULL
 WHERE params IS NOT NULL
   AND json_valid(params)
   AND NOT (action_type IN ('command', 'notify') AND EXISTS (
            SELECT 1 FROM json_each(CASE WHEN json_valid(routine_action.params)
                                         THEN CASE WHEN json_type(routine_action.params) = 'object'
                                                   THEN routine_action.params END END) j
             WHERE j.type = 'array'
                OR (j.type = 'object' AND EXISTS (
                    SELECT 1 FROM json_each(j.value) x WHERE x.type IN ('array', 'object')))));
