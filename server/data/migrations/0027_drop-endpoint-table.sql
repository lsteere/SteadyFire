-- Move endpoint type persistence onto device_service and drop the endpoint table.
--
-- The `endpoint` table was a last-known cache of (endpoint_type_id, revision)
-- keyed by endpoint_cid. Its only readers were the offline-node re-index path
-- and a handful of trigger/routine command handlers. device_service already
-- persists one row per user-facing service endpoint (rebuilt from live sync in
-- Device.syncNode), so the type rides there now and the separate table is dead
-- weight. Root endpoint 0 is intentionally NOT carried forward: it is never a
-- user-facing service, it is filtered out of every service list, and its only
-- real content (WiFi RSSI, BasicInformation) lives in memory-only clusters that
-- are unavailable while a node is offline regardless.

ALTER TABLE device_service ADD COLUMN endpoint_type_id integer;
ALTER TABLE device_service ADD COLUMN endpoint_type_revision integer;

-- Backfill from the table we're about to drop so existing services keep their
-- type across the migration without waiting for the next sync.
UPDATE device_service
   SET endpoint_type_id = (
           SELECT e.endpoint_type_id
             FROM endpoint e
            WHERE e.endpoint_cid = device_service.endpoint_cid),
       endpoint_type_revision = (
           SELECT e.endpoint_type_revision
             FROM endpoint e
            WHERE e.endpoint_cid = device_service.endpoint_cid)
 WHERE endpoint_cid IS NOT NULL;

DROP TABLE endpoint;
