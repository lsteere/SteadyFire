-- ============================================================================
-- 2010 — a YoLink Siren is a service that can be switched on   (schema v2.10)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The Siren has been sitting in the YoLink account the whole time, skipped on
-- every sync ("Skipping unmapped type Siren") because getNodeList only surfaces
-- types with a definition. This migration plus server/data/yolink/types/
-- Siren.json is the whole of the support — no adapter code changes, which is
-- the property the declarative catalog exists to have.
--
-- WHY On/Off AND NOT A SIREN-SHAPED CLUSTER. A siren makes exactly one noise,
-- so its whole state is "sounding or not" — which is cluster 6. That also
-- makes it groupable with everything else that makes noise: a Group fans ONE
-- command with ONE params object out to every member (Routine.
-- _executeCommandOnGroup), so members can only share a group if they answer
-- the same command. Cluster 6 is the shared answer. The richer Play/Stop of an
-- annunciator (the Pi speaker, the SpeakerHub) rides a SEPARATE cluster those
-- devices carry in ADDITION to cluster 6, precisely so this grouping survives.
-- See docs/annunciators-and-sirens.md.
--
-- WHY THE PRIVATE ID RANGE. Matter defines no siren device type, so this takes
-- the next id in the private range already established by 61006 GarageDoor and
-- 61007 Valve. Ids there are ours and mean nothing on any wire.
--
-- primary_cluster_id 6 / primary_attribute_id 0 — OnOff is both what the card
-- shows and what a watch fires on. icon_always_hot 0: a siren's hot state is
-- sounding, which is genuinely On, so it needs no inversion (unlike the valve,
-- which shows hot when Closed).
--
-- service_image is deliberately NULL — artwork comes later, and a NULL image
-- falls back the same way LeakSensor does rather than pointing at a file that
-- is not there.
INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, scope, superset,
     primary_cluster_id, service_image, icon_always_hot,
     primary_attribute_id, identity_attribute_id)
VALUES
    ('YoLink', 61008, 'Siren', 'Simple', 'Endpoint', NULL,
     6, NULL, 0,
     0, 0);

-- Clusters the type exposes. Only OnOff is required — battery and signal are
-- reported opportunistically (signal rides MQTT reports only and is backfilled
-- from node.last_wifi_rssi after a restart), so a Siren that has not reported
-- since boot must still index as a valid service.
--
-- All three clusters and every attribute the definition maps (6.0, 47.12, 54.4)
-- already exist for protocol 'YoLink' — this migration adds no dictionary rows
-- beyond the type itself.
INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 61008,  6, 1, 1),
    ('YoLink', 61008, 47, 0, 1),
    ('YoLink', 61008, 54, 0, 1);
