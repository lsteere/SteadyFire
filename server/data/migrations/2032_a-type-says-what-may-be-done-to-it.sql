-- ============================================================================
-- 2032 — a type says what may be done to it                (schema v2.32)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- First migration of the work that folds ALERTS into ROUTINES. It ships alone
-- and changes nothing about alerts — it closes the safety hole that absorbing
-- them would otherwise open, which is why it must land FIRST.
--
-- ★ THE HOLE. `DeviceService._AUTONOMOUS_ORIGINS` lists the origins a user
-- override suppresses, and 'alert' is deliberately absent: whoever once
-- silenced a speaker must still hear the smoke alarm. The moment an alert
-- becomes a routine it arrives carrying ORIGIN.ROUTINE, which IS suppressed —
-- so a held speaker would swallow the leak alarm, silently.
--
-- The fix is not another origin. It is that the override was asking the wrong
-- question. An override protects a DURABLE STATE A PERSON CHOSE — a light they
-- turned off staying off, a plug they switched on staying on. A speaker has no
-- durable state to protect: its "on" is transient and ends by itself. It was
-- never a candidate, and the origin exclusion was standing in for a type fact
-- nobody had written down.

-- ── Which types make noise ──────────────────────────────────────────────────
-- ★ NOTHING ALREADY EXPRESSED THIS — all three candidates were checked and all
-- three fail:
--   · `cluster_command_dict.is_repeatable` is 1 on exactly two rows, Local.Play
--     and YoLink.Play. It MISSES THE SIREN, which sounds via `On` (repeatable 0
--     — deliberately, migration 2021: "On means be on; only Play means sound
--     now"). A siren excluded from the override fix is the whole point missed.
--   · The `ANN` FeatureMap misses it too: only SpeakerHub.json declares ANN.
--     Local's Play is `required_feature NULL`, the Siren declares nothing.
--   · `endpoint_type_dict.class` is 'Simple' on all three noisemakers, same as
--     a light.
--
-- So it is stated here, once, as a property of the TYPE.
ALTER TABLE endpoint_type_dict ADD COLUMN is_annunciator integer NOT NULL DEFAULT 0;

-- Siren (YoLink 61008), Pi speaker (Local 61009), SpeakerHub (YoLink 61009).
-- Keyed on endpoint_type_id and protocol, never on name: the dict spells the
-- light types with SLASHES ('On/OffLight', 'On/OffPlug-inUnit') and a name-based
-- WHERE is a silent no-op when it guesses wrong.
UPDATE endpoint_type_dict SET is_annunciator = 1
 WHERE (protocol = 'YoLink' AND endpoint_type_id IN (61008, 61009))
    OR (protocol = 'Local'  AND endpoint_type_id = 61009);

-- ── Which types a user override may hold ────────────────────────────────────
-- ⚠ OPT-IN, AND THE POLARITY IS THE POINT. The two spellings fail in opposite
-- directions and the failures are not equally bad:
--   · default 1 (opt-out) — a noisemaker type added later is overridable until
--     someone remembers to flip it. A silenced speaker swallows an alarm.
--   · default 0 (opt-in)  — a light type added later ignores overrides until
--     someone flips it. The override "doesn't work" on one new type.
-- The first is a safety failure, the second an annoyance. Safety wins, and the
-- cost is this migration having to name every type that keeps the behaviour.
ALTER TABLE endpoint_type_dict ADD COLUMN is_overridable integer NOT NULL DEFAULT 0;

-- The full Matter light family — 256 On/OffLight, 257 DimmableLight,
-- 268 ColorTemperatureLight, 269 ExtendedColorLight — plus outlets
-- (266 On/OffPlug-inUnit) and the YoLink dimmer (260).
--
-- ★ WHY OUTLETS AND WHY ALL FOUR LIGHTS. An earlier draft of this list held
-- only 256/257 and the two switch types. Checked against the live database:
-- 269 ExtendedColorLight is a LIVE service, so a colour light would have lost
-- its override while a dimmable one kept it — an inconsistency nobody chose.
-- And 266 has FOUR live services, the most numerous switchable type in the
-- house; an outlet running a lamp or a heater is the textbook override case.
--
-- ⚠ VERIFIED BEFORE WRITING: exactly one service_settings row carries a
-- configured override (user_override_seconds = -1, the indefinite TOGGLE latch)
-- and it is a YoLink 260 DimmerSwitch — in this list. Every other row has
-- user_override_seconds NULL, and the `timer` table holds ZERO rows of
-- timer_type 'override'. So nothing configured and nothing running changes
-- behaviour on this migration; only what is OFFERED from here on does.
--
-- Matter 259 On/OffLightSwitch is deliberately NOT here: it is a client
-- (controller) device type with no load state of its own, and has no live
-- services. Flip it from the Device Catalog page if that ever stops being true.
UPDATE endpoint_type_dict SET is_overridable = 1
 WHERE (protocol = 'Matter' AND endpoint_type_id IN (256, 257, 266, 268, 269))
    OR (protocol = 'YoLink' AND endpoint_type_id = 260);

-- ── Release any latch a now-unoverridable service is holding ────────────────
-- ★ A LATCH OUTLIVES THE SETTING THAT ARMED IT. `override_held` is an
-- indefinite hold with no clock — it persists across restart by design. Once
-- the User Override card is gated on is_overridable, a service holding a latch
-- on a type that lost the flag would keep suppressing routine commands with no
-- UI left anywhere to release it.
--
-- Zero rows are held today (verified), so this is defensive. It stays because
-- the next install to run this migration will not be this one.
--
-- Dialect-neutral on purpose: the protocol is recovered by LIKE against the cid
-- prefix rather than instr()/strpos(), which are spelled differently in SQLite
-- and PostgreSQL. `||` concatenation is common to both.
UPDATE service_settings
   SET override_held = 0, override_held_state = NULL, override_held_since = NULL
 WHERE override_held = 1
   AND endpoint_cid NOT IN (
       SELECT ds.endpoint_cid
         FROM device_service ds
         JOIN endpoint_type_dict etd
           ON etd.endpoint_type_id = ds.endpoint_type_id
          AND ds.endpoint_cid LIKE etd.protocol || '.%'
        WHERE etd.is_overridable = 1
   );
