-- ============================================================================
-- 0017 — Drop redundant system_name from cluster_dict / attribute_dict /
--        cluster_command_dict
-- ============================================================================
-- All three tables carried two columns that were always seeded to the identical
-- string: `name` (NOT NULL) and `system_name` (nullable). Verified 1:1 across
-- every row in the live DB (148 cluster rows, 1112 attribute rows, 441 command
-- rows, zero divergence). All application reads now resolve the canonical name
-- from `name`; `system_name` is removed as dead redundancy.
--
-- NOTE: the payload FIELD named `system_name` sent to clients (in primary_attrs,
-- node-detail clusters/attributes, etc.) is a separate wire-contract field and
-- is unchanged — it is simply populated from `name` now.
--
-- Plain DROP COLUMN is valid on both SQLite (>= 3.35) and PostgreSQL, so this is
-- a generic migration. No index referenced the column.
-- ============================================================================

ALTER TABLE cluster_dict         DROP COLUMN system_name;
ALTER TABLE attribute_dict       DROP COLUMN system_name;
ALTER TABLE cluster_command_dict DROP COLUMN system_name;
