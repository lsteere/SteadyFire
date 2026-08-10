-- ============================================================================
-- 2019 — the alarm is one call, not a siren            (schema v2.19)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- alarm.wav has been rebuilt as a KLAXON: one shrill sweep climbing from 283 Hz
-- to 735 Hz, about a second long, and then it is over. The file
-- it replaces was a continuous 800/1000 Hz two-tone warble authored to run
-- forever —
-- migration 2011 recorded it as `is_loopable` for exactly that reason, and that
-- reason is now gone.
--
-- ⚠ LOOPING IS A PROPERTY OF THE SOUND, AND THIS SOUND DOES NOT LOOP. Joined to
-- itself the new clip does not become a longer siren, it becomes the same call
-- made again — which is what Repeat is for and what a duration cannot express.
-- Leaving the flag set would let a routine ask for a ten-minute alarm and get
-- ten minutes of a one-second call restarting, with the sweep's rest punched
-- through it every second.
UPDATE sound_library
   SET is_loopable = 0
 WHERE sound_id = 'alarm';

-- ── What this takes away, on purpose ────────────────────────────────────────
-- ★ THE Play EDITOR WILL STOP OFFERING Duration, and nothing needed changing to
-- make that happen. `Local.getArgApplies` computes which urgencies offer a
-- Duration from the LIVE library rather than from a hardcoded rung, so with no
-- active loopable sound left the answer is "none" and the field simply is not
-- drawn. That was the design's own claim about itself (see 2012 and
-- docs/annunciators-and-sirens.md §2.3); this is the first time it has been
-- taken up on it.
--
-- Getting Duration back is therefore a matter of adding a sound that can
-- honestly hold a note — a real siren bed authored to loop — not of restoring
-- this flag on a clip that would seam once a second.
--
-- Repeat is untouched and is now the whole of "sound it for longer": it counts
-- extra calls, each one a complete sweep. No stored routine action carries a
-- Duration (checked against the live database), so nothing saved is being
-- reinterpreted here.
