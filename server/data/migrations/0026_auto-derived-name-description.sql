-- ============================================================================
-- 0026 — trigger/routine auto_derived_name + auto_derived_description
-- ============================================================================
-- A watch/routine name (and now description) defaults to a summary derived from
-- its configuration — the first "When" condition for a watch, the first action
-- for a routine. While a value is still that auto-derived default, it should
-- FOLLOW the configuration: change the condition and the name/description
-- re-derives, so a renamed condition never leaves a stale name behind. Typing a
-- custom value opts out; clearing it back to blank re-arms the auto behavior.
--
-- "Is this value still the auto-default, or did the user customize it?" is a
-- real fact about the row, so it is stored here rather than guessed by comparing
-- the stored text to a freshly recomputed summary (which breaks the moment a
-- location label changes, and misfires if a custom value happens to match).
--
-- Existing rows default to 0 (custom): nothing that predates this migration
-- will ever silently rename itself. The follow-the-configuration behavior
-- applies to items created or saved from here on, where the server writes the
-- flag explicitly.
--
-- ADD COLUMN ... INTEGER NOT NULL DEFAULT 0 is valid on both SQLite (>= 3.35)
-- and PostgreSQL, so this is a generic migration.
-- ============================================================================

ALTER TABLE trigger ADD COLUMN auto_derived_name        INTEGER NOT NULL DEFAULT 0;
ALTER TABLE trigger ADD COLUMN auto_derived_description INTEGER NOT NULL DEFAULT 0;

ALTER TABLE routine ADD COLUMN auto_derived_name        INTEGER NOT NULL DEFAULT 0;
ALTER TABLE routine ADD COLUMN auto_derived_description INTEGER NOT NULL DEFAULT 0;
