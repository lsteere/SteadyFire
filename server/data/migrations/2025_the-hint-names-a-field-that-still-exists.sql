-- ============================================================================
-- 2025 — the hint names a field that still exists         (schema v2.25)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- ⚠ BOTH Message HINTS TELL THE USER TO "add an Urgency", AND THERE HAS BEEN NO
-- SUCH ARGUMENT SINCE MIGRATION 2020. Urgency stopped being a Play argument when
-- the sounds directory became the library — naming a file said nothing about how
-- urgent the occasion was — and these two sentences were left behind pointing at
-- a control that is no longer drawn.
--
-- That is worse than merely stale. The hint appears under the very field a user
-- fills in to make the speaker say something, and it answers the question they
-- are actually asking ("can I have words without a chime?") with an instruction
-- they cannot follow. The honest answer is now a value in the Sound picklist —
-- "None (message only)" — so the hint names that instead.
--
-- ★ THE Local AND YoLink SENTENCES STAY DIFFERENT, on purpose. A Pi annunciator
-- picks a FILE and can therefore pick none; a SpeakerHub has four tones burned
-- into it and no filesystem, so it has no Sound argument at all and nothing to
-- set to None. Wording them identically would offer the hub a control it does
-- not have.

UPDATE cluster_command_arg_dict
   SET notes = 'Spoken aloud. Set Sound to "None" for words with no sound before '
            || 'them. Needs a configured TTS voice.'
 WHERE protocol = 'Local' AND cluster_id = 6 AND name = 'Message';

UPDATE cluster_command_arg_dict
   SET notes = 'Spoken aloud by the hub. It sounds the hub''s tone first; the '
            || 'hub cannot speak without one.'
 WHERE protocol = 'YoLink' AND cluster_id = 6 AND name = 'Message';

-- ── Why the YoLink sentence changed meaning and not just wording ────────────
-- The old one promised the hub would speak "with no tone" on its own. It never
-- could: `playAudio` carries tone and message together, and the tone argument is
-- not optional at the device. The sentence described the Pi's behaviour and was
-- copied onto a device that does not share it — which is the same class of
-- mistake as the Urgency reference, one line further down.
