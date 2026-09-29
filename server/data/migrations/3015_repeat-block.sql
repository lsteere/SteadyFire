-- ============================================================================
-- 3015 — Repeat / End Repeat replaces Run Another Routine's "Repeat for"
--                                                            (schema v3.15)
--
-- A Repeat is a pair of MARKER ROWS in the routine's one flat step list
-- (routine_action.action_type 'repeat' | 'end_repeat'), exactly like If / End
-- (migration 3007): no new table, and its count rides in the Repeat row's
-- params as {"times": N} or {"seconds": N}. See shared/RoutineBlocks.js.
--
-- The old per-step repeat_ms is retired. A Run Another Routine step that used
-- it becomes  Repeat {seconds} → Run Another Routine → End Repeat,  so it keeps
-- doing what it did. Milliseconds round UP to whole seconds. A value above the
-- new limit (300 s by default) is kept as it was: the engine caps it and the
-- routine is reported until it is edited.
--
-- ⚠ EXCEPT INSIDE AN IF. Blocks do not nest, so a repeated step inside an If
-- cannot become a Repeat — and converting it anyway would make the whole
-- routine refuse to run. It keeps its Run Another Routine step and runs it
-- ONCE. A routine that stopped running altogether would be the worse outcome.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

-- The steps to convert, with how many converted steps come before each in the
-- same routine (each one adds two rows above everything after it).
CREATE TEMP TABLE _repeat_rows AS
SELECT a.routine_cid, a.execution_order, a.repeat_ms
  FROM routine_action a
 WHERE a.action_type = 'run_routine'
   AND a.repeat_ms > 0
   AND (SELECT COUNT(*) FROM routine_action b
         WHERE b.routine_cid = a.routine_cid AND b.execution_order < a.execution_order
           AND b.action_type = 'if')
     = (SELECT COUNT(*) FROM routine_action b
         WHERE b.routine_cid = a.routine_cid AND b.execution_order < a.execution_order
           AND b.action_type = 'end_if');

-- Make room. Negated first, then flipped back, so no row lands on a key another
-- row still holds partway through the shift. An If's tests are keyed by its
-- execution_order and move with it (an If is never itself converted).
UPDATE routine_condition
   SET execution_order = -(execution_order + 2 * (
           SELECT COUNT(*) FROM _repeat_rows r
            WHERE r.routine_cid = routine_condition.routine_cid
              AND r.execution_order < routine_condition.execution_order))
 WHERE routine_cid IN (SELECT routine_cid FROM _repeat_rows);

UPDATE routine_action
   SET execution_order = -(execution_order + 2 * (
           SELECT COUNT(*) FROM _repeat_rows r
            WHERE r.routine_cid = routine_action.routine_cid
              AND r.execution_order < routine_action.execution_order)
       + CASE WHEN EXISTS (SELECT 1 FROM _repeat_rows r
                            WHERE r.routine_cid = routine_action.routine_cid
                              AND r.execution_order = routine_action.execution_order)
              THEN 1 ELSE 0 END)
 WHERE routine_cid IN (SELECT routine_cid FROM _repeat_rows);

UPDATE routine_condition SET execution_order = -execution_order WHERE execution_order < 0;
UPDATE routine_action    SET execution_order = -execution_order WHERE execution_order < 0;

-- The Repeat above each converted step, and the End Repeat below it.
INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            on_error, enabled, is_parallel, is_dangling, created_at)
SELECT r.routine_cid,
       r.execution_order + 2 * (SELECT COUNT(*) FROM _repeat_rows p
                                 WHERE p.routine_cid = r.routine_cid
                                   AND p.execution_order < r.execution_order),
       'repeat',
       '{"seconds":' || ((r.repeat_ms + 999) / 1000) || '}',
       'continue', 1, 0, 0, CURRENT_TIMESTAMP
  FROM _repeat_rows r;

INSERT INTO routine_action (routine_cid, execution_order, action_type,
                            on_error, enabled, is_parallel, is_dangling, created_at)
SELECT r.routine_cid,
       r.execution_order + 2 * (SELECT COUNT(*) FROM _repeat_rows p
                                 WHERE p.routine_cid = r.routine_cid
                                   AND p.execution_order < r.execution_order) + 2,
       'end_repeat',
       'continue', 1, 0, 0, CURRENT_TIMESTAMP
  FROM _repeat_rows r;

DROP TABLE _repeat_rows;

ALTER TABLE routine_action DROP COLUMN repeat_ms;
