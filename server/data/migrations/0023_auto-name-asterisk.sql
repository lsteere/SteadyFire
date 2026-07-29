-- ============================================================================
-- 0023 — the asterisk IS the flag
-- ============================================================================
-- Migration 0026 of the old stream (folded into 0001_baseline) added
-- `auto_derived_name` / `auto_derived_description` to `watch` and `routine` to
-- record whether the text in `name` was written by a user or generated from the
-- row's configuration. It answered the right question and stored the answer in
-- the wrong place.
--
-- Two problems, both structural:
--
-- 1. TWO REPRESENTATIONS OF ONE FACT. The boolean said "this is generated";
--    the text said what was generated. Nothing kept them agreeing, and when
--    they disagreed there was no way to tell which was right — the flag was
--    invisible, so a stale name looked exactly like a name the user chose.
--
-- 2. INVISIBLE TO THE PERSON IT CONCERNS. A user reading a watch list could not
--    tell a generated name from one they typed, so a name that had drifted out
--    of date read as a deliberate choice.
--
-- Both close by moving the flag INTO the text: a leading "*" means generated.
-- One source of truth, visible at a glance, and — the part that makes this pay
-- for itself — a user can hand a field back to the generator by typing a "*" in
-- front of it, with no checkbox and no separate control. "Find everything that
-- is auto-named" becomes `WHERE name LIKE '*%'`, which works unchanged on any
-- future table that grows a name, so widening auto-naming costs no schema.
--
-- The convention lives in shared/Utils.js (AUTO_NAME_PREFIX, isAutoName,
-- stripAutoName, markAutoName) so client and server read it identically.
--
-- ⚠ "*" is reserved from here on: a CUSTOM name cannot begin with one, and any
-- name that does will be overwritten by the generator on the next save. No row
-- in the wild starts with "*" today (the character had no meaning until now),
-- so the backfill below cannot collide with a name someone chose.
--
-- Ownership also changes hands with this migration: derivation used to happen
-- in the client editors at save time, which is why an auto name went stale the
-- moment a group/mode/alert/location it mentioned was renamed elsewhere — the
-- only code that could rebuild it was the editor that owned that one row. The
-- server now derives (managers/AutoName.js) and re-derives after any rename.
-- ============================================================================

-- Backfill: everything the boolean called generated gets the marker. Guarded on
-- NOT LIKE '*%' so re-running against a partially-migrated row cannot double
-- the prefix.
UPDATE watch
   SET name = '*' || name
 WHERE auto_derived_name = 1 AND name IS NOT NULL AND name NOT LIKE '*%';

UPDATE watch
   SET description = '*' || description
 WHERE auto_derived_description = 1 AND description IS NOT NULL AND description NOT LIKE '*%';

UPDATE routine
   SET name = '*' || name
 WHERE auto_derived_name = 1 AND name IS NOT NULL AND name NOT LIKE '*%';

UPDATE routine
   SET description = '*' || description
 WHERE auto_derived_description = 1 AND description IS NOT NULL AND description NOT LIKE '*%';

-- The booleans are now redundant. Dropping rather than leaving them is the
-- point of the migration: a second copy of this fact is what created the
-- disagreement in the first place.
ALTER TABLE watch   DROP COLUMN auto_derived_name;
ALTER TABLE watch   DROP COLUMN auto_derived_description;
ALTER TABLE routine DROP COLUMN auto_derived_name;
ALTER TABLE routine DROP COLUMN auto_derived_description;
