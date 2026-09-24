-- ============================================================================
-- 3007 — a routine can ask before it acts: If / Else / End   (schema v3.7)
--
-- If, Else and End are MARKER ROWS in the routine's one flat step list
-- (routine_action.action_type 'if' | 'else' | 'end_if'), matched by nesting
-- depth at run time — see shared/RoutineBlocks.js. Kept flat so the primary
-- key, the editor's drag order and replace-on-save all stay what they are.
--
-- An If's tests live in their own table, never as JSON in params: a cid inside
-- a JSON blob is invisible to the cid registry, which is how migration 0024's
-- endpoint_state modifier went unaudited. One row per test; `condition_match`
-- on the If row says whether ALL or ANY of them must hold.
--
-- The tests are keyed by the If row's (routine_cid, execution_order), which is
-- only safe because a routine's steps are always replaced wholesale on save.
-- The three per-step commands that renumbered rows in place had no sender and
-- are retired here, so nothing can move a step out from under its tests.
--
-- When an If cannot tell (its sensor is offline) and nobody was looking, the
-- house says so at the unreadable device's own importance — Notify me or Wake
-- me — through the two system routines seeded below, on the precedent of
-- Device Offline / Critical Device Offline.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE routine_action ADD COLUMN condition_match text;

CREATE TABLE routine_condition (
    routine_cid         text    NOT NULL,
    execution_order     integer NOT NULL,
    seq                 integer NOT NULL,
    -- attribute: a sensor reading     (target_cid = attribute cid or group:attr)
    -- mode:      the active mode      (target_cid = mode cid)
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
        CHECK (test_kind IN ('attribute', 'mode', 'subsystem', 'online')),
    CONSTRAINT routine_condition_comparison_operator_check
        CHECK (comparison_operator IN ('eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'outside')),
    CONSTRAINT routine_condition_member_match_check
        CHECK (member_match IS NULL OR member_match IN ('every', 'any'))
);

-- Retired: no client, tool or script sends them (see the header).
DELETE FROM authz_command
 WHERE command IN ('routine.actionUpsert', 'routine.actionReorder', 'routine.actionDelete');

-- The two notices for an If that could not tell, with nobody there to ask.
INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.a059f193-dbe6-4f17-84d4-3beb7cc147f0', 'Routine Could Not Check',
       'Fires when a routine''s If step cannot read a device set to Notify me — it is offline or not reporting — and nobody started the routine from the app. Someone who did is told on the spot instead.',
       1, '2026-09-24T00:00:00.000Z', 'condition.unknown', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'condition.unknown');

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.63559b1d-63f6-4ca4-8e96-d7181d52d63a', 'Critical Routine Could Not Check',
       'Fires when a routine''s If step cannot read a device set to Wake me — it is offline or not reporting — and nobody started the routine from the app.',
       1, '2026-09-24T00:00:00.000Z', 'condition.unknown.critical', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'condition.unknown.critical');

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel, created_at)
SELECT 'Rout.a059f193-dbe6-4f17-84d4-3beb7cc147f0', 1, 'notify',
       '{"channels":["app_notification","email"],"message":"{message}","audience":["all"]}',
       0, 'continue', 1, 0, '2026-09-24T00:00:00.000Z'
 WHERE EXISTS (SELECT 1 FROM routine WHERE routine_cid = 'Rout.a059f193-dbe6-4f17-84d4-3beb7cc147f0')
   AND NOT EXISTS (SELECT 1 FROM routine_action
                    WHERE routine_cid = 'Rout.a059f193-dbe6-4f17-84d4-3beb7cc147f0');

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel, created_at)
SELECT 'Rout.63559b1d-63f6-4ca4-8e96-d7181d52d63a', 1, 'notify',
       '{"channels":["app_notification","email","tts"],"message":"CRITICAL - {message}","audience":["all"],"annunciator_cid":"@speaker","Volume":80}',
       0, 'continue', 1, 0, '2026-09-24T00:00:00.000Z'
 WHERE EXISTS (SELECT 1 FROM routine WHERE routine_cid = 'Rout.63559b1d-63f6-4ca4-8e96-d7181d52d63a')
   AND NOT EXISTS (SELECT 1 FROM routine_action
                    WHERE routine_cid = 'Rout.63559b1d-63f6-4ca4-8e96-d7181d52d63a');
