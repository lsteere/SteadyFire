-- ============================================================================
-- 2014 — a Pi speaker says On or Off, not "true"              (schema v2.14)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Migration 2012 declared the Local annunciator's OnOff as a MAPPED boolean and
-- then never seeded the map. Every sync since has logged
--   MISSING_DATA  CLUSTER_ADAPTER_DICT: protocol=Local cluster_id=6
--                 attribute_id=0 inbound_value=false
-- once per speaker, and ValueResolver._resolveMapped has fallen through to the
-- raw value on every read.
--
-- The fallback is not cosmetic. A miss returns hot_value AND is_active as NULL,
-- and is_active is the LOGICAL on/off the whole client switches on: the card's
-- power icon lights from `is_active === true`, so a Pi speaker could sound the
-- house and still draw itself as silent. The visible symptom was the word
-- "true" where a state should be.
--
-- These are the same two rows YoLink's cluster 6 already carries, for the same
-- attribute, and they are deliberately identical to it: an annunciator's On IS
-- sounding, so it is hot (hot_value 1) exactly as a siren's On is. Naming the
-- two states something more specific to sound — "Sounding" / "Silent" — is a
-- real improvement and NOT bundled here, because an endpoint-type override row
-- resolves to a different internal_value than the generic row that
-- resolveCommandExpectedValue reads, and that gap is what a write confirmation
-- compares. Worth doing for both protocols at once, deliberately, with the
-- confirmation path checked first.
INSERT INTO cluster_adapter_dict
    (protocol, cluster_id, attribute_id, internal_value, inbound_value,
     endpoint_type_id, endpoint_type_name, hot_value)
VALUES
    ('Local', 6, 0, 'Off', 'false', 0, NULL, 0),
    ('Local', 6, 0, 'On',  'true',  0, NULL, 1);
