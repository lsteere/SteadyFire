-- ============================================================================
-- 3010 — a cluster event can be kept off the watch picker   (schema v3.10)
-- cluster_event_dict gains suppress_watch, the same question attribute_dict
-- already answers per attribute: do NOT offer this as a watch source. Until now
-- the watch picker offered every catalog event of every cluster on an endpoint,
-- so a bridged device listed BridgedDeviceBasicInformation's StartUp, ShutDown,
-- Leave and ReachableChanged beside its real events, with nothing to turn off.
--
-- Every row starts at 0 (offered, as before). Which events to suppress is set in
-- the Device Catalog editor, not here.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE cluster_event_dict ADD COLUMN suppress_watch integer NOT NULL DEFAULT 0;
