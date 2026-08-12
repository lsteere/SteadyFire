-- ============================================================================
-- 2026 — a field that explains itself needs no sentence   (schema v2.26)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Four of the five Play arguments carried a sentence under the input, and read
-- together they were noise: five fields, four paragraphs, on a form whose whole
-- job is "make this speaker do something". Each one restated what the control
-- already showed — a picklist of sounds explained that it lists sounds, a
-- volume slider explained that it sets volume — and the stack of them made the
-- action editor look complicated in proportion to how little it was saying.
--
-- ⚠ THE NOTES COLUMN IS THE ONLY SOURCE OF THAT LINE, so clearing it removes the
-- sentence from EVERY surface that renders these arguments, not just the routine
-- editor: the watch, mode and time-frame editors answering a routine's "?" show
-- the same descriptor. That is the intent — the sentence was equally redundant
-- in all of them — but it is worth knowing before wondering where it went.
--
-- ★ Duration KEEPS ITS SENTENCE, and that is the line worth drawing. "How long
-- to keep sounding. Loopable sounds only." says something the control cannot:
-- the field appears and disappears depending on which sound is chosen, and
-- without the sentence its coming and going looks like a bug. A hint earns its
-- place by explaining behaviour the user would otherwise have to infer.
--
-- ★ Message's "Needs a configured TTS voice" is not deleted, it is PROMOTED —
-- it now rides in the field's own label ("Message (Needs TTS to work)"), where a
-- user reads it before typing rather than after. See Local.getArgLabel; it lives
-- in the adapter because it is a fact about how THIS annunciator speaks.
--
-- Migration 2025 rewrote the Message sentence one commit before this cleared it.
-- Not wasted: 2025 also fixed the YoLink hint, which stays.

UPDATE cluster_command_arg_dict
   SET notes = NULL
 WHERE protocol = 'Local'
   AND cluster_id = 6
   AND name IN ('Sound', 'Message', 'Volume', 'Repeat');
