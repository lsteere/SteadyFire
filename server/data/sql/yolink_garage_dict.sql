-- ============================================================================
-- YoLink dictionary seed — Garage door (treated as TWO independent services)
-- ============================================================================
-- YoLink exposes the garage door opener as two separate devices, and we model
-- them as two separate services (no pairing/merging):
--   DoorSensor  -> ContactSensor (BooleanState 69): door Open/Closed (read-only)
--   GarageDoor  -> On/Off "operate" switch (cluster 6): pulses the YS4906-UC
--                  controller (On/Off -> setState open/close, like the plug)
--
-- The DoorSensor mapping also covers standalone YoLink door sensors.
--
-- Reuses Matter ContactSensor (type 21) + BooleanState (69). The GarageDoor
-- controller has no Matter device-type equivalent, so it uses a YoLink-private
-- synthetic endpoint type id (61006). Cluster 6 + On/Off commands and cluster 54
-- (RSSI) are already seeded. Idempotent; hand-run migration.
-- ============================================================================

BEGIN;

-- ── cluster_dict (BooleanState) ─────────────────────────────────────────────
INSERT INTO cluster_dict
    (protocol, cluster_id, revision, name, description, define, domain, is_deprecated, system_name, is_utility)
VALUES
    ('YoLink', 69, 3, 'BooleanState', 'A single boolean state (e.g. a contact/door sensor).', 'BOOLEAN_STATE_CLUSTER', 'General', 0, 'BooleanState', 0)
ON CONFLICT (protocol, cluster_id) DO NOTHING;

-- ── attribute_dict (StateValue) ─────────────────────────────────────────────
INSERT INTO attribute_dict
    (protocol, cluster_id, attribute_id, name, type, value_category, multiplier, precision, define,
     min_value, max_value, is_writable, is_optional, is_nullable, is_deprecated,
     suppress, suppress_display, suppress_trigger, log_changes, suppress_routine, user_interactive,
     system_name, include_with_primary, is_telemetry)
VALUES
    ('YoLink', 69, 0, 'StateValue', 'boolean', 'mapped', 1, 0, 'STATE_VALUE', NULL, NULL, 0, 0, 0, 0,  0, 0, 0, 1, 0, 0, 'StateValue', 0, 0)
ON CONFLICT (protocol, cluster_id, attribute_id) DO NOTHING;

-- ── cluster_adapter_dict ────────────────────────────────────────────────────
-- DoorSensor (BooleanState): false=Open (hot), true=Closed — mirrors Matter's
-- ContactSensor. The GarageDoor controller deliberately gets NO custom labels:
-- it's a contextless momentary toggle with no real open/closed state, so its
-- OnOff resolves via the generic On/Off rows — which is what the operate
-- write-confirmation expects (custom labels here caused a spurious timeout).
INSERT INTO cluster_adapter_dict
    (protocol, cluster_id, attribute_id, internal_value, inbound_value, zdisplay_name, endpoint_type_id, endpoint_type_name, hot_value)
VALUES
    ('YoLink', 69, 0, 'Off',    'false', 'Off',    0,  'Default',    0),
    ('YoLink', 69, 0, 'On',     'true',  'On',     0,  'Default',    0),
    ('YoLink', 69, 0, 'Open',   'false', 'Open',   21, 'DoorSensor', 1),
    ('YoLink', 69, 0, 'Closed', 'true',  'Closed', 21, 'DoorSensor', 0)
ON CONFLICT (protocol, cluster_id, attribute_id, inbound_value, endpoint_type_id) DO NOTHING;

-- ── endpoint_type_dict ──────────────────────────────────────────────────────
-- Type 21 = Matter ContactSensor, relabeled "DoorSensor" for YoLink. 61006 is a
-- YoLink-private synthetic type (no Matter garage-door device type exists).
INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, code_name, scope, system_name, primary_cluster_id)
VALUES
    ('YoLink', 21,    'DoorSensor', 'Simple', 'MA-contactsensor', 'Endpoint', 'DoorSensor', 69),
    ('YoLink', 61006, 'GarageDoor', 'Simple', 'YL-garagedoor',    'Endpoint', 'GarageDoor', 6)
ON CONFLICT (protocol, endpoint_type_id) DO NOTHING;

-- ── endpoint_type_cluster_dict ──────────────────────────────────────────────
INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 21,    69, 1, 1),   -- door sensor: BooleanState
    ('YoLink', 21,    47, 0, 1),   -- door sensor: battery
    ('YoLink', 21,    54, 0, 1),   -- door sensor: signal
    ('YoLink', 61006, 6,  1, 1),   -- controller: On/Off (operate)
    ('YoLink', 61006, 54, 0, 1)    -- controller: signal
ON CONFLICT (protocol, endpoint_type_id, cluster_id) DO NOTHING;

COMMIT;
