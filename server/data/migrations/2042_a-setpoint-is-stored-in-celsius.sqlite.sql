-- ============================================================================
-- 2042 — a setpoint is stored in Celsius                   (schema v2.42)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- A routine's temperature values were stored in whatever unit the person who
-- typed them was reading — Fahrenheit, here — and nothing ever converted them.
--
-- ★★ THIS IS THE DATA HALF OF A BUG THAT NEVER WORKED, NOT A REGRESSION. There
-- has never been an outbound conversion anywhere: DeviceService.writeClusterAttribute
-- handed the stored number straight to the adapter, and a Matter setpoint is
-- held in hundredths of a degree Celsius. A routine setting a thermostat to 71
-- wrote 0.71 °C — refused by the device, acknowledged as a successful write,
-- and visible only as a setpoint that never moved. The one surface that worked,
-- the Device Control page, did Matter's ×100 itself in the client, which is why
-- the gap survived: whichever caller happened to speak the protocol's own
-- encoding was right and every other caller was silently wrong.
--
-- The code now says what the number means: a value crossing into the server is
-- the SYSTEM's (Celsius, the same number every reading is reported in), the
-- user's unit is converted at the input, and the protocol's ×100 is applied
-- once by ValueResolver.toWire. This migration moves the stored rows to match,
-- because a migration that changes a field's MEANING rewrites the rows rather
-- than every place that reads them.
--
-- ⚠ THE AUTHOR'S UNIT IS NOT RECORDED, so it has to be inferred, and the
-- inference is the value itself: no thermostat setpoint is 41 °C (106 °F), and
-- none is 40 °F (4 °C) either, so a stored value above 40 can only ever have
-- been Fahrenheit. Anything at or below it is already Celsius and is left
-- exactly as it stands — a °C user's 22 must not be "converted".
--
-- The band this cannot serve is a genuine setpoint between 35 °F and 40 °F,
-- which is below freezing and not a temperature anyone heats or cools a room
-- to. Verified against the live database before writing: the only two stored
-- values are 71 and 66, both authored by a Fahrenheit reader.
--
-- Rounded to four decimals: 71 °F is 21.6667 °C, and the last of that precision
-- is an artefact of the unit it was typed in. The wire rounds again to the
-- attribute's own multiplier, so the stored decimals only ever have to survive
-- being read back into the box the user typed them in.

-- ── The routine's own fixed values ──────────────────────────────────────────
-- A temperature attribute is identified by attribute_dict, not by a list here:
-- the cluster is the last segment of the action's target_cid, and the attribute
-- is named in its params. A group target names no cluster and matches nothing,
-- which is the same limit every other reader of these rows has.
UPDATE routine_action
   SET params = json_set(params, '$.value',
           ROUND((json_extract(params, '$.value') - 32) * 5.0 / 9.0, 4))
 WHERE action_type = 'write_attribute'
   AND json_type(params, '$.value') IN ('integer', 'real')
   AND json_extract(params, '$.value') > 40
   AND EXISTS (
           SELECT 1 FROM attribute_dict ad
            WHERE ad.type         = 'temperature'
              AND ad.attribute_id = json_extract(routine_action.params, '$.attribute_id')
              AND routine_action.target_cid LIKE '%.' || ad.cluster_id
       );

-- ── The answers callers supply to a parameterized one ───────────────────────
-- A watch, a Do-schedule time-frame or a mode hangs its answer on the `action`
-- row that links it to the routine. The answer is a temperature exactly when
-- the routine it answers asks for one — i.e. when the routine's marked
-- write_attribute row writes to a temperature attribute.
UPDATE action
   SET params = json_set(params, '$.value',
           ROUND((json_extract(params, '$.value') - 32) * 5.0 / 9.0, 4))
 WHERE json_type(params, '$.value') IN ('integer', 'real')
   AND json_extract(params, '$.value') > 40
   AND EXISTS (
           SELECT 1
             FROM routine_action ra
             JOIN attribute_dict ad
               ON ad.type         = 'temperature'
              AND ad.attribute_id = json_extract(ra.params, '$.attribute_id')
              AND ra.target_cid LIKE '%.' || ad.cluster_id
            WHERE ra.routine_cid = action.action_cid
              AND ra.action_type = 'write_attribute'
              AND json_extract(ra.params, '$.value') = '?'
       );
