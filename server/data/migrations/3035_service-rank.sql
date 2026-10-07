-- ============================================================================
-- 3035 — a device type says where its service stands on a device
-- (schema v3.35)
-- A device's services were ordered by the manufacturer's endpoint numbers, so an
-- IKEA motion sensor led with its light sensor: the wrong first tab and the
-- wrong picture for the whole device. service_rank orders them instead — lower
-- comes first, ties keep the endpoint order — and is applied by the device sync
-- on every pass, so a rank changed in the Device Catalog reaches devices already
-- paired. Every type starts at 50; only the readings that ride along on another
-- device's job are pushed back.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

ALTER TABLE endpoint_type_dict ADD COLUMN service_rank integer NOT NULL DEFAULT 50;

-- An air-quality sensor leads its own device, but not an air purifier.
UPDATE endpoint_type_dict SET service_rank = 60
 WHERE protocol = 'Matter' AND endpoint_type_id = 44;

UPDATE endpoint_type_dict SET service_rank = 70
 WHERE protocol IN ('Matter', 'YoLink') AND endpoint_type_id = 770;   -- TemperatureSensor

UPDATE endpoint_type_dict SET service_rank = 80
 WHERE (protocol IN ('Matter', 'YoLink') AND endpoint_type_id = 775)  -- HumiditySensor
    OR (protocol = 'Matter' AND endpoint_type_id IN (
            262,     -- LightSensor
            773,     -- PressureSensor
            774,     -- FlowSensor
            1300));  -- ElectricalMeter
