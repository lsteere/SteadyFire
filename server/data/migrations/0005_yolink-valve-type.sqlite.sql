-- ============================================================================
-- 0005 — yolink valve type
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Ships the YoLink Manipulator (water valve) catalog rows, endpoint type 61007,
-- to pair with the Manipulator entry in server/data/yolink/definitions.json.
-- The rows existed only on the authoring box, so a fresh install had no Valve
-- type at all — _loadCatalog would warn "unknown endpoint_type_id 61007" and
-- the service would render with no name and no image.
--
-- It also repairs an INVERTED hot_value on a box that already carries the rows.
-- hot_value is not cosmetic: YoLink has no native Toggle, so
-- YoLink.resolveCommand turns Toggle into a concrete On/Off from
-- getPrimaryHotValue() === 1. Marking the CLOSED state hot made every tap
-- resolve to Off, which re-sent `setState close` to an already-closed valve —
-- no state change, no report, so the next tap sent Off again. Hot must track
-- the state On produces: On sends `state: open`, so Open is the hot value.

-- The endpoint type. icon_always_hot 0 — the valve reports real state, so the
-- image follows it (WaterMain-hot.svg / WaterMain-cold.svg).
INSERT OR IGNORE INTO "endpoint_type_dict"
    ("protocol", "endpoint_type_id", "name", "class", "scope", "superset",
     "primary_cluster_id", "service_image", "icon_always_hot",
     "primary_attribute_id", "identity_attribute_id")
VALUES ('YoLink', 61007, 'Valve', 'Simple', 'Endpoint', NULL, 6, 'WaterMain', 0, 0, 0);

-- Its clusters: OnOff (open/closed), WiFiNetworkDiagnostics (LoRa signal), and
-- PowerSource — the valve runs on mains but carries a backup battery, which
-- Manipulator.getState reports as `battery` 0-4 alongside the state.
INSERT OR IGNORE INTO "endpoint_type_cluster_dict"
    ("protocol", "endpoint_type_id", "cluster_id", "is_required", "is_server")
VALUES ('YoLink', 61007, 6, 1, 1);
INSERT OR IGNORE INTO "endpoint_type_cluster_dict"
    ("protocol", "endpoint_type_id", "cluster_id", "is_required", "is_server")
VALUES ('YoLink', 61007, 54, 0, 1);
INSERT OR IGNORE INTO "endpoint_type_cluster_dict"
    ("protocol", "endpoint_type_id", "cluster_id", "is_required", "is_server")
VALUES ('YoLink', 61007, 47, 0, 1);

-- Device-specific display names for OnOff, mirroring GarageDoor (61006):
-- a valve reads Open/Closed, not On/Off. Open is the hot state (see above).
INSERT OR IGNORE INTO "cluster_adapter_dict"
    ("protocol", "cluster_id", "attribute_id", "internal_value", "inbound_value",
     "endpoint_type_id", "endpoint_type_name", "hot_value")
VALUES ('YoLink', 6, 0, 'Open', 'true', 61007, 'Valve', 1);
INSERT OR IGNORE INTO "cluster_adapter_dict"
    ("protocol", "cluster_id", "attribute_id", "internal_value", "inbound_value",
     "endpoint_type_id", "endpoint_type_name", "hot_value")
VALUES ('YoLink', 6, 0, 'Closed', 'false', 61007, 'Valve', 0);

-- Repair pass for a box that already has the rows (the INSERTs above no-op
-- there). Idempotent: a correct box is unchanged.
UPDATE "cluster_adapter_dict" SET "hot_value" = 1
 WHERE "protocol" = 'YoLink' AND "cluster_id" = 6 AND "attribute_id" = 0
   AND "endpoint_type_id" = 61007 AND "inbound_value" = 'true';
UPDATE "cluster_adapter_dict" SET "hot_value" = 0
 WHERE "protocol" = 'YoLink' AND "cluster_id" = 6 AND "attribute_id" = 0
   AND "endpoint_type_id" = 61007 AND "inbound_value" = 'false';
