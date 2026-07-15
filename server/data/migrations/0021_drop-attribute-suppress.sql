-- ============================================================================
-- 0021 — Drop unused attribute_dict.suppress column
-- ============================================================================
-- `suppress` was a generic "hide this attribute" flag with exactly one reader:
-- NODE_GET_CONTROL's writable-attribute filter (the manual device-control
-- page). It was surfaced in the Device Catalog editor as "Hide from Routine
-- editor", but the Routine editor actually gates on suppress_routine — so the
-- label was wrong and the flag governed the manual control surface, not
-- Routines. Verified against the live DB: 0/1112 rows ever set suppress=1, so
-- it never fired. The NODE_GET_CONTROL filter drops the clause in the same
-- change (behaviour identical today), leaving suppress_routine as the single,
-- correctly-scoped routine-exclusion flag.
--
-- Plain DROP COLUMN is valid on both SQLite (>= 3.35) and PostgreSQL, so this
-- is a generic migration. No index referenced the column. Follows the pattern
-- of migration 0018.
-- ============================================================================

ALTER TABLE attribute_dict DROP COLUMN suppress;
