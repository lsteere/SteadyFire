-- ============================================================================
-- 0007 — RSSI telemetry display
-- ============================================================================
-- Surface YoLink Wi-Fi RSSI (cluster 54 / attribute 4) in Sensor History.
--
--   * is_telemetry = 1 + log_changes = 1: route each report's signal reading to
--     the telemetry time-series store (Event.record needs both), NOT event_log
--     (telemetry rows are excluded from the audit log).
--   * is_utility = 1 on cluster 54: it's a diagnostics cluster. RSSI now rides a
--     service's primary_attrs (so the client can chart it — see
--     Device.buildPrimaryAttrs), and is_utility keeps pickPrimaryAttr from ever
--     mistaking it for the service's headline reading.
--
-- Idempotent UPDATEs; a no-op on any DB already carrying these values.
-- ============================================================================

UPDATE cluster_dict
   SET is_utility = 1
 WHERE protocol = 'YoLink' AND cluster_id = 54;

UPDATE attribute_dict
   SET is_telemetry = 1,
       log_changes  = 1
 WHERE protocol = 'YoLink' AND cluster_id = 54 AND attribute_id = 4;
