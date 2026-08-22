-- ============================================================================
-- 2050 — a lamp is set by a control, not a ramp   (schema v2.50)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- A colour bulb offered NINETEEN actions in the routine editor: cluster 6's
-- three, cluster 8's two, and all fourteen of cluster 768. Nine of those
-- fourteen are ramp and step variants — Move, Step, Stop, MoveColorTemperature
-- — which exist so a wall dimmer can act while a button is HELD DOWN. A routine
-- has no held button; it names a destination and goes there.
--
-- The rule applied here is "suppress what a CONTROL now covers", not the
-- broader "suppress everything except On/Off/Toggle" that was considered first.
-- Measured against the live catalog, the broad version would also have removed
-- LockDoor/UnlockDoor, Play, UpOrOpen/DownOrClose, Open/Close, SetTemperature,
-- Boost, ChangeToMode, SelfTestRequest and SuppressAlarm — the flag is global
-- per command row and the picklist is not only lights.
--
-- ⚠ SUPPRESSING IS NOT DISABLING. eligibleCommands deliberately does not read
-- suppress_routine; the flag means "do not OFFER this in an authoring picker."
-- The controls still send several of these, exactly as Local's On is sent by
-- StateCommandControl while carrying the flag.
--
-- Deliberately NOT filtered by protocol. Matter had MoveToLevel suppressed and
-- YoLink had the same command offered — one command, two answers, for no reason
-- either protocol could state. Keyed on the cluster alone, both agree now and
-- any protocol seeded with these clusters later agrees without being listed.

-- LevelControl: every setter but MoveToLevelWithOnOff (4), which is the one the
-- brightness control sends. MoveToClosestFrequency (8) goes too — it sets a
-- lamp's flicker frequency, which no control covers and no routine wants.
UPDATE cluster_command_dict
   SET suppress_routine = 1
 WHERE cluster_id = 8
   AND command_id IN (0, 1, 2, 3, 5, 6, 7, 8);

-- ColorControl: everything except MoveToHueAndSaturation (6) and
-- MoveToColorTemperature (10) — the two the colour control sends.
--
-- ⚠ MoveToColor (7) IS SUPPRESSED WITH THEM, and it is the one real loss: it
-- is the only colour setter an XY-only bulb accepts. Its arguments are ColorX
-- and ColorY, raw CIE coordinates 0–65279 that nobody can author by typing, so
-- offering it was never a capability anyone could use. There is no XY-only lamp
-- in the fleet; the day there is, it needs a control, not a picklist row.
UPDATE cluster_command_dict
   SET suppress_routine = 1
 WHERE cluster_id = 768
   AND command_id NOT IN (6, 10);

-- ── The arguments, in units a person uses ────────────────────────────────────
-- MoveToLevelWithOnOff.Level is declared int8u with a maximum of 254, so the
-- editor asked the user to type 137 where every other surface in the app says
-- 54%. ColorTemperatureMireds is worse: mireds, and they run BACKWARDS.
--
-- ★ THE VOCABULARY ALREADY EXISTS. attribute_dict.conversion_type spells these
-- two quantities 'level' and 'color_temp' — the same names, for the same
-- quantities, on the read side. Declaring the ARGUMENTS with them gives the
-- input one conversion table instead of a special case per unit.
--
-- ⚠ NOT 'percent'. That type already means "the wire itself is 0–100"
-- (Local.6 Volume, Matter.129 TargetLevel); declaring Level as a percent would
-- send 54 as a raw level and dim the lamp to 21%.
--
-- ★ NO ROW IS REWRITTEN. Stored params stay in wire units — only the DISPLAY
-- changes — so no routine authored before this means something different after.
UPDATE cluster_command_arg_dict
   SET type = 'level'
 WHERE cluster_id = 8
   AND command_id IN (0, 4)
   AND name = 'Level';

-- Bounds so the control has ends to travel between. Matter left Level's minimum
-- unstated, which leaves a slider with nothing to anchor on.
UPDATE cluster_command_arg_dict
   SET min_value = '0', max_value = '254'
 WHERE cluster_id = 8
   AND command_id IN (0, 4)
   AND name = 'Level';

UPDATE cluster_command_arg_dict
   SET type = 'color_temp'
 WHERE cluster_id = 768
   AND command_id = 10
   AND name = 'ColorTemperatureMireds';

-- The travel of the Kelvin slider, stated in mireds because that is the unit
-- the column holds: 153 mireds = 6536 K and 500 mireds = 2000 K, the range a
-- tunable-white lamp covers. ⚠ THE SMALLER MIRED VALUE IS THE COOLER LIGHT —
-- the pair inverts on the way to Kelvin, which is why the control sorts it and
-- never trusts which end is called min.
--
-- A device with a narrower range clamps; one with a wider range is not offered
-- the extremes. The schema cannot know either — these arrive per device as
-- ColorTempPhysicalMin/MaxMireds, which the routine editor has no endpoint to
-- read them from.
UPDATE cluster_command_arg_dict
   SET min_value = '153', max_value = '500'
 WHERE cluster_id = 768
   AND command_id = 10
   AND name = 'ColorTemperatureMireds';
