-- ============================================================================
-- 3008 — an If can ask which mode a switch is leaving or entering   (schema v3.8)
--
-- A mode's routines run INSIDE the switch: deselect while the old mode is still
-- active, select once the new one is. So the 'mode' test could only ever answer
-- what the routine already knew — the other end of the switch was invisible.
-- Two new kinds read it from the run itself (Mode.js puts both ends on the
-- context; a Run Routine step inherits them):
--
--   mode_from: the mode the switch is leaving   (target_cid = mode cid, or
--   mode_to:   the mode the switch is entering   NULL for "no mode")
--
-- Nothing is stored about switches: a run not started by one cannot tell.
--
-- SQLite cannot alter a CHECK, so the table is rebuilt with the wider one.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

CREATE TABLE routine_condition_new (
    routine_cid         text    NOT NULL,
    execution_order     integer NOT NULL,
    seq                 integer NOT NULL,
    -- attribute: a sensor reading     (target_cid = attribute cid or group:attr)
    -- mode:      the active mode      (target_cid = mode cid)
    -- mode_from: the mode a switch is leaving   (target_cid = mode cid or NULL)
    -- mode_to:   the mode a switch is entering  (target_cid = mode cid or NULL)
    -- subsystem: a server subsystem   (subsystem_key, NOT a cid)
    -- online:    a service reachable  (target_cid = endpoint cid or group cid)
    test_kind           text    NOT NULL,
    target_cid          text,
    target_type         text,
    subsystem_key       text,
    comparison_operator text    NOT NULL DEFAULT 'eq',
    internal_value      text,
    threshold_value     text,
    -- A group target: must EVERY member pass, or ANY one?
    member_match        text,
    created_at          text,
    CONSTRAINT routine_condition_pkey PRIMARY KEY (routine_cid, execution_order, seq),
    CONSTRAINT routine_condition_test_kind_check
        CHECK (test_kind IN ('attribute', 'mode', 'mode_from', 'mode_to', 'subsystem', 'online')),
    CONSTRAINT routine_condition_comparison_operator_check
        CHECK (comparison_operator IN ('eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'outside')),
    CONSTRAINT routine_condition_member_match_check
        CHECK (member_match IS NULL OR member_match IN ('every', 'any'))
);

INSERT INTO routine_condition_new
     (routine_cid, execution_order, seq, test_kind, target_cid, target_type,
      subsystem_key, comparison_operator, internal_value, threshold_value,
      member_match, created_at)
SELECT routine_cid, execution_order, seq, test_kind, target_cid, target_type,
       subsystem_key, comparison_operator, internal_value, threshold_value,
       member_match, created_at
  FROM routine_condition;

DROP TABLE routine_condition;
ALTER TABLE routine_condition_new RENAME TO routine_condition;
