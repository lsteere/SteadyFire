-- ============================================================================
-- 0019 — endpoint_type_dict.icon_always_hot
-- ============================================================================
-- Type-level flag: when set, the service always renders its "hot" icon variant
-- as long as the device is online, regardless of the primary attribute's
-- hot_value. Needed for service types whose "healthy/active" state has no
-- per-value hot/cold semantic to drive the icon:
--
--   Matter ElectricalSensor — telemetry (power/energy); no boolean primary
--   YoLink GarageDoor       — OnOff primary toggles hot/cold by open/closed,
--                             but the service should read hot whenever online
--
-- This leaves attribute-level hot_value untouched (display names like
-- Open/Closed and hot/cold text colour via isHotValue still work); it only
-- pins the icon. Consumed server-side in Device.buildServicePojo and
-- client-side in EndpointIcon (effectiveHotValue fallback).
--
-- ADD COLUMN ... INTEGER NOT NULL DEFAULT 0 is valid on both SQLite (>= 3.35)
-- and PostgreSQL, so this is a generic migration. Default 0 preserves every
-- existing service's current icon behaviour.
-- ============================================================================

ALTER TABLE endpoint_type_dict ADD COLUMN icon_always_hot INTEGER NOT NULL DEFAULT 0;

UPDATE endpoint_type_dict SET icon_always_hot = 1
 WHERE (protocol = 'Matter' AND name = 'ElectricalSensor')
    OR (protocol = 'YoLink' AND name = 'GarageDoor');
