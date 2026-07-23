-- ============================================================================
-- 0006 — valve hot icon on CLOSED
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A shut water valve is a fault condition, not a resting state — it means
-- something tripped. Show the hot (glowing) image when the YoLink Manipulator
-- (endpoint type 61007) reads Closed, and the cold image when it reads Open.
--
-- This is safe ONLY because hot_value is now purely visual. It previously did
-- double duty as the logical on/off — YoLink.resolveCommand read it to turn
-- Toggle into a concrete On/Off — so migration 0005 had to force Open hot to
-- keep the valve togglable. That job now belongs to the `is_active` facet
-- resolved by ValueResolver._isActiveState from the row's inbound_value, which
-- these UPDATEs do not touch: Open stays inbound 'true' and therefore stays
-- logically ON. Toggle, the power button, and the switch position are unaffected.
--
-- Deliberately NOT applied to the GarageDoor (61006): an open garage door is
-- the notable state there, so Open-hot already reads correctly.

UPDATE "cluster_adapter_dict" SET "hot_value" = 1
 WHERE "protocol" = 'YoLink' AND "cluster_id" = 6 AND "attribute_id" = 0
   AND "endpoint_type_id" = 61007 AND "inbound_value" = 'false';

UPDATE "cluster_adapter_dict" SET "hot_value" = 0
 WHERE "protocol" = 'YoLink' AND "cluster_id" = 6 AND "attribute_id" = 0
   AND "endpoint_type_id" = 61007 AND "inbound_value" = 'true';
