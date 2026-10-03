-- ============================================================================
-- 3028 — the whole network on one map   (schema v3.28)
-- The Mesh card becomes the Network card: every device, under what it reaches
-- the server through — the Thread mesh, the Wi-Fi access point, a bridge, or a
-- YoLink hub by way of YoLink's cloud.
--
-- node gains last_gateway_id: the hub that last heard this device. YoLink
-- names it (loraInfo.gatewayId) only on a device's own reports, never on a
-- state read, and a battery sensor reports a few times a day — without keeping
-- it, every restart would leave most YoLink devices under "hub unknown" for
-- hours. Same reason, and same write-through, as last_wifi_rssi.
--
-- YoLink endpoint type 61010 'Hub': the YS1603 hub, which carries devices but
-- has nothing to control or sense. A node with no service endpoint never gets
-- a device row, so the hub is given one endpoint of this type — the same role
-- a Matter bridge's Aggregator endpoint plays — and its card shows whether it
-- is online. No image-state rules: hot while online.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

ALTER TABLE node ADD COLUMN last_gateway_id text;

INSERT INTO endpoint_type_dict (protocol, endpoint_type_id, name, class, scope, superset, primary_cluster_id, service_image, primary_attribute_id, is_annunciator, is_overridable)
SELECT 'YoLink', 61010, 'Hub', 'Simple', 'Endpoint', NULL, NULL, 'Aggregator', 0, 0, 0
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 61010);
