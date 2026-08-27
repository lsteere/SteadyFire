-- ============================================================================
-- 2069 — a deadband is not twenty degrees                  (schema v2.69)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- `MinSetpointDeadBand` (Matter 513.25) was seeded with multiplier 1, so its
-- value reached the client as the RAW int8s the device sends.
--
-- That attribute is not in degrees. The Matter spec counts it in steps of
-- 0.1 °C, and the CHIP definition proves it in one token:
--
--     <attribute code="0x0019" name="MinSetpointDeadBand" type="int8s"
--                min="0" writable="true" default="20" .../>
--
-- A default of 20 is 2.0 °C, the ordinary gap a thermostat keeps between heat
-- and cool. Read at multiplier 1 it is twenty degrees Celsius — a deadband
-- wider than the whole comfortable range, which would have pinned both
-- setpoints the moment anything enforced it.
--
-- Nothing enforced it, which is why this sat unnoticed: the setpoint arrows
-- clamped to the absolute limits only and ignored the deadband entirely, so a
-- user could walk the heat setpoint straight past cool. The client-side fix
-- lands in the same change as this migration, and it needs the value in the
-- same unit as every other temperature it compares against.
--
-- ★ NO ROWS TO REWRITE. Attribute VALUES live in memory only, so a multiplier
-- change takes effect on the next report — there is no stored history in the
-- old scale to migrate. ValueResolver applies `raw * multiplier` on the way in
-- and `value / multiplier` on the way out, so the write path becomes correct
-- by the same edit.
--
-- ⚠ `unit` stays NULL and `type` stays int8s ON PURPOSE. This is a DIFFERENCE
-- between two temperatures, not a temperature. Calling it '°C' would invite
-- formatAttributeValue to convert it for a Fahrenheit user with the absolute
-- formula, and 2.5 °C would render as 36.5 °F instead of the 4.5 °F it means.

UPDATE attribute_dict
   SET multiplier = 0.1
 WHERE protocol     = 'Matter'
   AND cluster_id   = 513
   AND attribute_id = 25;
