-- ============================================================================
-- 3078 — node_quirk is gone, and whole numbers stored as '39.0'  (schema v3.78)
--
-- node_quirk replaced the endpoint type a given model reported with a
-- corrected one. Its two rows (vendor 4488, products 513/514) named no device
-- this house has ever paired, and came with no note saying what they were for.
-- Removed with its loader and the lookup in SyncService._syncEndpoints.
--
-- node:sqlite bound every JS number as a REAL, and a TEXT column stores a REAL
-- as text: a Matter node_id of 39 was written as '39.0', beside a node_cid
-- ending in '.39'. SQLite._bind now binds a whole number as an integer; this
-- repairs the rows already written. Only a value whose part before '.0' is all
-- digits is touched, so a YoLink id or a range_.measures of '1026.0' (cluster
-- 1026, attribute 0 — a real string) is left alone.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

DROP TABLE IF EXISTS node_quirk;

UPDATE node SET node_id = substr(node_id, 1, length(node_id) - 2)
 WHERE node_id GLOB '[0-9]*.0'
   AND substr(node_id, 1, length(node_id) - 2) NOT GLOB '*[^0-9]*';

UPDATE node SET vendor_id = substr(vendor_id, 1, length(vendor_id) - 2)
 WHERE vendor_id GLOB '[0-9]*.0'
   AND substr(vendor_id, 1, length(vendor_id) - 2) NOT GLOB '*[^0-9]*';

UPDATE node SET product_id = substr(product_id, 1, length(product_id) - 2)
 WHERE product_id GLOB '[0-9]*.0'
   AND substr(product_id, 1, length(product_id) - 2) NOT GLOB '*[^0-9]*';

UPDATE note SET updated_at = substr(updated_at, 1, length(updated_at) - 2)
 WHERE updated_at GLOB '[0-9]*.0'
   AND substr(updated_at, 1, length(updated_at) - 2) NOT GLOB '*[^0-9]*';
