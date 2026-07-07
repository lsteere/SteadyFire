-- ============================================================================
-- YoLink dimmer -> Matter DimmerSwitch type 260 (deterministic reset)
-- ============================================================================
-- An earlier dimmer seed used 257 (DimmableLight, relabeled "Dimmer"); the
-- dimmer should be Matter's DimmerSwitch type 260. This clears any prior 257/260
-- YoLink dimmer rows and re-inserts the canonical 260 identity, so the result is
-- the same no matter what state the dict is currently in. Idempotent.
--
-- After running, restart the server: a dimmer that synced as 257 re-syncs to 260
-- (getEndpointList now returns 260), updating its endpoint row.
-- ============================================================================

BEGIN;

DELETE FROM endpoint_type_dict          WHERE protocol = 'YoLink' AND endpoint_type_id IN (257, 260);
DELETE FROM endpoint_type_cluster_dict  WHERE protocol = 'YoLink' AND endpoint_type_id IN (257, 260);

INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, code_name, scope, system_name, primary_cluster_id)
VALUES
    ('YoLink', 260, 'DimmerSwitch', 'Simple', 'MA-dimmerswitch', 'Endpoint', 'DimmerSwitch', 6);

INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 260, 6,  1, 1),   -- On/Off
    ('YoLink', 260, 8,  1, 1),   -- LevelControl (brightness)
    ('YoLink', 260, 54, 0, 1);   -- RSSI (signal)

COMMIT;
