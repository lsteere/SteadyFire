-- ============================================================================
-- 3057 — {device_name}, {service_name}, {location}   (schema v3.57)
-- {source_device_name} was labelled "Device Name" but held a name WITH its
-- location in brackets — the service's name on a watch fire, the device's on
-- an offline notice. It is replaced by three independent tokens that each give
-- only their own value (shared/Shared.js TEMPLATE_TOKENS). Every stored
-- template is rewritten so it says exactly what it said before:
--
--   offline / online notices   → {device_name} ({location})
--   everything else            → {service_name} ({location})
--
-- {node_name} and {triggering_device_name} were older spellings of the same
-- joined name and are rewritten the same way. The old keys still resolve
-- (Notification.js fillTemplate) for any template this does not reach.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

UPDATE routine_action
   SET params = REPLACE(REPLACE(REPLACE(params,
                    '{source_device_name}',     '{device_name} ({location})'),
                    '{node_name}',              '{device_name} ({location})'),
                    '{triggering_device_name}', '{device_name} ({location})')
 WHERE routine_cid IN (SELECT routine_cid FROM routine
                        WHERE system_key IN ('node.offline', 'node.offline.critical',
                                             'node.online',  'node.online.critical'));

UPDATE routine_action
   SET params = REPLACE(REPLACE(REPLACE(params,
                    '{source_device_name}',     '{service_name} ({location})'),
                    '{node_name}',              '{service_name} ({location})'),
                    '{triggering_device_name}', '{service_name} ({location})')
 WHERE params LIKE '%{source_device_name}%'
    OR params LIKE '%{node_name}%'
    OR params LIKE '%{triggering_device_name}%';
