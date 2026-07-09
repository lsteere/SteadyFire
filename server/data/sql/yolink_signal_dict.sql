-- ============================================================================
-- YoLink dictionary seed — RF signal strength (RSSI)
-- ============================================================================
-- Every YoLink report/getState carries loraInfo.signal (RSSI in dBm, negative).
-- Surface it via Matter's Wi-Fi diagnostics RSSI so the existing signal
-- indicator renders it with no client change:
--   cluster 54 (Wi-FiNetworkDiagnostics), attribute 4 (RSSI, int8s dBm)
-- DeviceService.getWifiRssi() matches these by system_name ('Wi-FiNetworkDiagnostics'
-- / 'RSSI') and scans the whole node, so the cluster rides each device's primary
-- endpoint (see YoLink._signalAttr).
--
-- is_telemetry = 1 + log_changes = 1: signal fluctuates on every report, so it's
-- routed to the telemetry time-series store (for Sensor History charts), NOT
-- event_log — telemetry readings are excluded from the audit log, so there's no
-- event_log spam. The in-memory value still updates (the card badge reads it
-- live). is_utility = 1 on the cluster keeps RSSI off the service headline.
-- (See migration 0007_rssi-telemetry-display.)
--
-- Idempotent; hand-run migration.
-- ============================================================================

BEGIN;

INSERT INTO cluster_dict
    (protocol, cluster_id, revision, name, description, define, domain, is_deprecated, system_name, is_utility)
VALUES
    ('YoLink', 54, 1, 'Wi-FiNetworkDiagnostics', 'Network diagnostics for the device radio link (RSSI).', 'WIFI_NETWORK_DIAGNOSTICS_CLUSTER', 'General', 0, 'Wi-FiNetworkDiagnostics', 1)
ON CONFLICT (protocol, cluster_id) DO NOTHING;

INSERT INTO attribute_dict
    (protocol, cluster_id, attribute_id, name, type, value_category, multiplier, precision, conversion_type, unit, define,
     min_value, max_value, is_writable, is_optional, is_nullable, is_deprecated,
     suppress, suppress_display, suppress_trigger, log_changes, suppress_routine, user_interactive,
     system_name, include_with_primary, is_telemetry)
VALUES
    ('YoLink', 54, 4, 'RSSI', 'int8s', 'numeric', 1, 0, NULL, NULL, 'WIFI_RSSI', '-120', '0', 0, 1, 1, 0,  0, 0, 1, 1, 1, 0, 'RSSI', 0, 1)
ON CONFLICT (protocol, cluster_id, attribute_id) DO NOTHING;

-- The diagnostics cluster rides each device's primary endpoint type. (260/
-- DimmerSwitch is seeded with its 54 row in yolink_dimmer_dict.sql.)
INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 266, 54, 0, 1),   -- plug
    ('YoLink', 263, 54, 0, 1),   -- motion
    ('YoLink', 770, 54, 0, 1)    -- temp/humidity (temperature endpoint)
ON CONFLICT (protocol, endpoint_type_id, cluster_id) DO NOTHING;

COMMIT;
