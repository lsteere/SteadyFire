-- ============================================================================
-- 0003 — drop endpoint type dead columns
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Drop four unused columns from endpoint_type_dict:
--   description  — no readers anywhere
--   code_name    — no readers anywhere
--   revision     — no readers; null on every record. (The live per-endpoint
--                  type revision is `endpoint.endpoint_type_revision`, from the
--                  protocol at sync — NOT this dict column.)
--   system_name  — an exact duplicate of `name` on every record; its one reader
--                  (Device.js icon_name) is repointed to `name` in this release.
-- KEPT: primary_cluster_id (the endpoint-type headline-attribute selector, used
-- by buildPrimaryAttrs → pickPrimaryAttr on every service card).
--
-- SQLite (3.35+, bundled with node:sqlite) supports ALTER TABLE DROP COLUMN
-- directly — no table rebuild needed, as none of these columns is in the PK
-- (protocol, endpoint_type_id) or any index.
ALTER TABLE endpoint_type_dict DROP COLUMN description;
ALTER TABLE endpoint_type_dict DROP COLUMN code_name;
ALTER TABLE endpoint_type_dict DROP COLUMN revision;
ALTER TABLE endpoint_type_dict DROP COLUMN system_name;
