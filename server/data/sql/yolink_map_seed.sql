-- ============================================================================
-- YoLink mapping seed  (HUMAN-OWNED — the implemented subset)
-- ============================================================================
-- The native -> canonical translation that replaces YoLink._DEVICE_MAP. These
-- rows reproduce the previously hardcoded behavior EXACTLY for the 7 supported
-- device types — no functional change, just moved from code to data.
--
--   yolink_endpoint_map    type -> synthesized endpoints (services)
--   yolink_attribute_map   native field -> canonical cluster/attr + transform
--   yolink_command_map     canonical command -> native method
--
-- source_field is the documented catalog path (validated against
-- yolink_attribute_dict at load; loraInfo.* is the MQTT-report envelope and
-- is whitelisted). transform names a fn in YoLink._TRANSFORMS; transform_arg /
-- params_template / echo are JSON. method is the bare action, type-prefixed at runtime.
--
-- Never touched by the importer. Generic SQL; idempotent; hand-run.
-- ============================================================================

BEGIN;

DELETE FROM yolink_command_map;
DELETE FROM yolink_attribute_map;
DELETE FROM yolink_endpoint_map;

-- ── endpoints (services) per type ───────────────────────────────────────────
-- Lower endpoint_id = the lead service; "primary" is decided downstream
-- (device_service.sort), not declared here.
INSERT INTO yolink_endpoint_map (yolink_type, endpoint_id, endpoint_type_id) VALUES
    ('Outlet',       1, 266),     -- On/OffPlug-inUnit
    ('MotionSensor', 1, 263),     -- MotionSensor (Occupancy)
    ('MotionSensor', 2, 770),     -- + onboard TemperatureSensor
    ('Dimmer',       1, 260),     -- DimmerSwitch (On/Off + Level)
    ('GarageDoor',   1, 61006),   -- momentary operate switch
    ('DoorSensor',   1, 21),      -- ContactSensor (BooleanState)
    ('LeakSensor',   1, 67),      -- LeakSensor (BooleanState)
    ('LeakSensor',   2, 770),     -- + onboard TemperatureSensor
    ('THSensor',     1, 770),     -- TemperatureSensor (+ shared battery/signal)
    ('THSensor',     2, 775);     -- HumiditySensor

-- ── native field -> canonical cluster/attribute + transform ─────────────────
INSERT INTO yolink_attribute_map (yolink_type, endpoint_id, source_field, cluster_id, attribute_id, transform, transform_arg) VALUES
    -- Outlet: On/Off plug
    ('Outlet',       1, 'state',                6,    0,  'bool_token',    '{"true":"open"}'),
    ('Outlet',       1, 'loraInfo.signal',      54,   4,  'signal',        NULL),
    -- MotionSensor: Occupancy (alert->1) + onboard temp
    ('MotionSensor', 1, 'state.state',          1030, 0,  'bool_num',      '{"true":"alert"}'),
    ('MotionSensor', 1, 'state.battery',        47,   12, 'battery_50',    NULL),
    ('MotionSensor', 1, 'loraInfo.signal',      54,   4,  'signal',        NULL),
    ('MotionSensor', 2, 'state.devTemperature', 1026, 0,  'temp_c100',     NULL),
    -- Dimmer: On/Off + brightness
    ('Dimmer',       1, 'state',                6,    0,  'bool_token',    '{"true":"open"}'),
    ('Dimmer',       1, 'brightness',           8,    0,  'level',         NULL),
    ('Dimmer',       1, 'loraInfo.signal',      54,   4,  'signal',        NULL),
    -- GarageDoor: momentary operate; state-less controller defaults closed
    ('GarageDoor',   1, 'state.state',          6,    0,  'bool_token',    '{"true":"open","default":false}'),
    ('GarageDoor',   1, 'loraInfo.signal',      54,   4,  'signal',        NULL),
    -- DoorSensor: BooleanState true=closed
    ('DoorSensor',   1, 'state.state',          69,   0,  'bool_token',    '{"true":"closed"}'),
    ('DoorSensor',   1, 'state.battery',        47,   12, 'battery_50',    NULL),
    ('DoorSensor',   1, 'loraInfo.signal',      54,   4,  'signal',        NULL),
    -- LeakSensor: BooleanState true=leak + onboard temp
    ('LeakSensor',   1, 'state.state',          69,   0,  'bool_token',    '{"true":"alert"}'),
    ('LeakSensor',   1, 'state.battery',        47,   12, 'battery_50',    NULL),
    ('LeakSensor',   1, 'loraInfo.signal',      54,   4,  'signal',        NULL),
    ('LeakSensor',   2, 'state.devTemperature', 1026, 0,  'temp_c100',     NULL),
    -- THSensor: temperature + humidity (two services) + shared battery/signal
    ('THSensor',     1, 'state.temperature',    1026, 0,  'temp_c100',     NULL),
    ('THSensor',     1, 'state.battery',        47,   12, 'battery_50',    NULL),
    ('THSensor',     1, 'loraInfo.signal',      54,   4,  'signal',        NULL),
    ('THSensor',     2, 'state.humidity',       1029, 0,  'humidity_c100', NULL);

-- ── canonical command -> native YoLink method (actuators only) ──────────────
-- method is the bare YoLink action; the interpreter prefixes the device type
-- ("<yolink_type>.<method>", e.g. Outlet.setState) since a device's commands are
-- always namespaced by its own type.
INSERT INTO yolink_command_map (yolink_type, cluster_id, command_name, method, params_template, param_transform, echo) VALUES
    -- Outlet On/Off
    ('Outlet',     6, 'On',                   'setState', '{"state":"open"}',  NULL,           NULL),
    ('Outlet',     6, 'Off',                  'setState', '{"state":"close"}', NULL,           NULL),
    -- Dimmer On/Off + brightness (level math is computed by the param builder)
    ('Dimmer',     6, 'On',                   'setState', '{"state":"open"}',  NULL,           NULL),
    ('Dimmer',     6, 'Off',                  'setState', '{"state":"close"}', NULL,           NULL),
    ('Dimmer',     8, 'MoveToLevel',          'setState', NULL,                'level_params', NULL),
    ('Dimmer',     8, 'MoveToLevelWithOnOff', 'setState', NULL,                'level_params', NULL),
    -- GarageDoor: momentary toggle (open==close pulse); carries optimistic echo
    ('GarageDoor', 6, 'On',                   'toggle',   '{}',                NULL,           '{"state":"open"}'),
    ('GarageDoor', 6, 'Off',                  'toggle',   '{}',                NULL,           '{"state":"close"}');

COMMIT;
