-- ============================================================================
-- 3009 — every When owns its Run   (schema v3.9)
-- A watch can hold several When → Run pairs (a fob's eight presses, a switch's
-- On and Off) instead of one Run shared by all its Whens. The run rows in
-- `action` move from the watch to its sources, so a source is the ONLY owner of
-- a Run and the engine has no fallback rule left to apply.
--
-- Each source that has no Run of its own receives a copy of its watch's list —
-- exactly the list that fired for it before, so no watch changes behaviour.
-- A source that already had its own (a Do grid row) keeps it. A watch whose
-- Whens must ALL be true ends up with its one Run on every source, which is how
-- the editor stores it from now on.
--
-- A watch with NO sources loses its list: it could never fire, and there is no
-- When left to hang a Run on.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO action (owner_cid, action_cid, on_event, execution_order, enabled, params)
SELECT s.source_cid, a.action_cid, a.on_event, a.execution_order, a.enabled, a.params
  FROM action a
  JOIN watch_source s ON s.watch_cid = a.owner_cid
 WHERE NOT EXISTS (SELECT 1 FROM action o WHERE o.owner_cid = s.source_cid);

DELETE FROM action
 WHERE owner_cid IN (SELECT watch_cid FROM watch);
