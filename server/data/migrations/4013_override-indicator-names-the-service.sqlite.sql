-- ============================================================================
-- 4013 — a hold indicator names the service, not its on/off cluster   (v4.13)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The user picks a SERVICE (or a group) to light while a hold lasts, but the
-- column held that service's on/off CLUSTER, so the app could only name it by
-- finding the same cluster in the live device list. A device missing from memory
-- (offline, or failing to sync) then showed its raw cid. The server now finds the
-- on/off cluster when it switches the indicator, and the column says what was
-- picked.
--
-- override_indicator_type goes: a group's cid says it is a group (isGroupCid).
--
-- A cluster cid is Protocol.fabric.node.endpoint.cluster: four dots. Dropping the
-- trailing digits and the dot before them leaves the endpoint.

UPDATE service_settings
   SET override_indicator_cid =
       substr(override_indicator_cid, 1, length(rtrim(override_indicator_cid, '0123456789')) - 1)
 WHERE override_indicator_cid IS NOT NULL
   AND override_indicator_type = 'cluster'
   AND length(override_indicator_cid) - length(replace(override_indicator_cid, '.', '')) = 4;

ALTER TABLE service_settings DROP COLUMN override_indicator_type;
