-- ============================================================================
-- 0024 — Service-layout pointers: identity/headline split + info-badge whitelist
-- ============================================================================
-- A service type's attribute 0 and its headline reading are DIFFERENT jobs:
--
--   identity_attribute_id (default 0) — the attribute whose value drives the
--     service IMAGE VARIANT (and, when whitelisted, an info badge). For most
--     types attr 0 IS the live state (OnOff, StateValue, MeasuredValue…) so the
--     default changes nothing. For descriptor-at-0 clusters it is the identity:
--     ElectricalPowerMeasurement.PowerMode (AC/DC), WindowCovering.Type, etc.
--
--   primary_attribute_id (default 0) — the attribute within the primary
--     cluster that supplies the HEADLINE value (the big number/state on the
--     card). ElectricalSensor points this at 8 (ActivePower, Watts) while the
--     image keeps following PowerMode at attr 0.
--
-- Both live on endpoint_type_dict next to primary_cluster_id, which stays the
-- single "which cluster is this type about" pointer. Defaults of 0 preserve
-- every existing type's behaviour (attr 0 = headline = identity).
--
--   attribute_dict.display_in_ui (default 0) — opt-in whitelist for the info-
--     badge render path: a visible-but-un-roled attribute (not interactive,
--     not telemetry) the UI should still surface as a small badge. Seeded on
--     PowerMode; the ~1000 config/metadata attributes stay hidden.
--
-- ADD COLUMN ... INTEGER NOT NULL DEFAULT 0 is valid on both SQLite (>= 3.35)
-- and PostgreSQL, so this is a generic migration.
-- ============================================================================

ALTER TABLE endpoint_type_dict ADD COLUMN primary_attribute_id  INTEGER NOT NULL DEFAULT 0;
ALTER TABLE endpoint_type_dict ADD COLUMN identity_attribute_id INTEGER NOT NULL DEFAULT 0;

ALTER TABLE attribute_dict ADD COLUMN display_in_ui INTEGER NOT NULL DEFAULT 0;

-- ElectricalSensor: headline = ActivePower (attr 8, Watts); identity stays
-- PowerMode (attr 0) driving the ac/dc image variant.
UPDATE endpoint_type_dict SET primary_attribute_id = 8
 WHERE protocol = 'Matter' AND name = 'ElectricalSensor';

-- PowerMode (ElectricalPowerMeasurement attr 0): AC/DC info badge.
UPDATE attribute_dict SET display_in_ui = 1
 WHERE protocol = 'Matter' AND cluster_id = 144 AND attribute_id = 0;

-- PowerMode is a DESCRIPTOR enum, not a hot/cold state — DC is not "off". The
-- importer's blanket hot_value = 0 wrongly marked its values cold (dim text,
-- and it blocked the variant convention: hot_value NULL is the "no hotness
-- concept" marker that lets a mapped identity value name the image variant,
-- AC → <image>-ac.svg).
UPDATE cluster_adapter_dict SET hot_value = NULL
 WHERE protocol = 'Matter' AND cluster_id = 144 AND attribute_id = 0;
