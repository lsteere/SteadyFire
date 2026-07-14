-- ============================================================================
-- 0018 — Drop unused attribute_dict columns
-- ============================================================================
-- Audited every attribute_dict column against actual application reads
-- (server, shared, client). Eight columns have zero reads anywhere in the
-- codebase — checked against the live DB, not just static grep:
--
--   notes             — 0/1112 rows ever set; never read
--   access            — 0/1112 rows ever set; never read
--   suppress_display  — 2/1112 rows hand-curated (Matter cluster 98), but the
--                        only code that checked it was commented out AND
--                        checked the wrong table (cluster_dict, not
--                        attribute_dict) — the suppression never fired
--   define            — populated by the Matter-spec importer (1103/1112
--                        rows); captured but never read downstream
--   entry_type        — populated by the importer (157/1112 rows); was also
--                        read internally by the importer itself to flag array
--                        attributes as value_category='complex', but that
--                        check is 100% redundant with type='array' (verified:
--                        every entry_type row has type='array' and vice
--                        versa) — the importer now checks type directly
--   default_value     — populated by the importer (84/1112 rows); never read
--   write_privilege    — populated by the importer (79/1112 rows); never read
--   is_deprecated      — populated by the importer (1/1112 rows); never read
--
-- import/import_clusters.js (the offline Matter-spec import tool) updated in
-- the same change to stop writing these columns (and the system_name column
-- already dropped in migration 0017).
--
-- Plain DROP COLUMN is valid on both SQLite (>= 3.35) and PostgreSQL, so this
-- is a generic migration. No index referenced any of these columns.
-- ============================================================================

ALTER TABLE attribute_dict DROP COLUMN notes;
ALTER TABLE attribute_dict DROP COLUMN access;
ALTER TABLE attribute_dict DROP COLUMN suppress_display;
ALTER TABLE attribute_dict DROP COLUMN define;
ALTER TABLE attribute_dict DROP COLUMN entry_type;
ALTER TABLE attribute_dict DROP COLUMN default_value;
ALTER TABLE attribute_dict DROP COLUMN write_privilege;
ALTER TABLE attribute_dict DROP COLUMN is_deprecated;
