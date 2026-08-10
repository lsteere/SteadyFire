-- ============================================================================
-- 2018 — Repeat counts repeats, and an argument says where it starts (v2.18)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- ── An argument can say where its control starts ────────────────────────────
-- ⚠ THIS IS A STARTING POSITION, NOT AN IMPLICIT VALUE. A wheel has to be
-- parked somewhere before the user touches it, and wherever it parks reads as
-- an answer already given — a Volume sitting on 0% looks like silence was
-- asked for. Until now the editor parked every wheel on min_value, which is
-- the one place that misreads worst.
--
-- Nothing is SENT because a control parked here: an untouched argument is
-- still absent from the params object, and absent still means whatever the
-- adapter says it means (Volume falls back to the server's default volume,
-- Urgency to SERIOUS). This column only decides what the user sees first.
ALTER TABLE cluster_command_arg_dict ADD COLUMN default_value text;

-- ── Repeat counts REPEATS ───────────────────────────────────────────────────
-- ★ THE NAME WAS TELLING THE TRUTH AND THE NUMBER WAS NOT. "Repeat" counted
-- PLAYS, so 1 and 0 both meant "sound it once" and there was no way to spell
-- "once" that read like once. YoLink documents the honest reading of the word
-- — "0 or null means not repeat" — and the canonical form now agrees with it,
-- which also deletes the -1 conversion at that adapter's edge.
--
-- Safe to change outright: no stored routine action carries a Repeat (checked
-- against the live database), so there is no saved count to reinterpret.
UPDATE cluster_command_arg_dict
   SET min_value = '0', default_value = '0',
       notes = 'Extra times to play it. 0 sounds it once.'
 WHERE cluster_id = 6 AND command_id = 64 AND name = 'Repeat'
   AND protocol IN ('Local', 'YoLink');

-- ── Volume is NOT given one here, on purpose ────────────────────────────────
-- ★ A STARTING POSITION IS A PROMISE ABOUT WHAT HAPPENS IF YOU LEAVE IT ALONE,
-- and Volume's answer is not a constant: an untouched Volume sends nothing, and
-- nothing means the server's configured default volume, which the user edits in
-- Server Config. A row here saying 50 would be a number this table cannot keep
-- true — the control would read 50% and the speaker would sound at 80%.
--
-- So Volume's default comes from the ADAPTER instead (Local.getArgDefault),
-- off the same expression that decides the actual playback volume. This column
-- is for arguments whose resting value really is fixed, like Repeat's 0.

-- ── The notes are shown to the user now ─────────────────────────────────────
-- They were written when each argument was seeded and then rendered nowhere;
-- `_buildArgList` now carries them onto the descriptor as the input's hint, so
-- they are read by whoever is filling the form in. That makes their accuracy
-- load-bearing, and two of them were quietly wrong about the rule they describe.
--
-- ⚠ A MESSAGE ALONE SPEAKS, WITH NO SOUND IN FRONT OF IT (shared/Audio.js
-- playParts). "Spoken aloud after the alert sound" said the opposite, and the
-- opposite is the reading that puts a siren in front of "Network restored".
UPDATE cluster_command_arg_dict
   SET notes = 'Which alert sound to play. Each speaker answers from the sounds it has. Left blank, a sound still plays — unless you give a Message instead.'
 WHERE cluster_id = 6 AND command_id = 64 AND name = 'Urgency' AND protocol = 'Local';

UPDATE cluster_command_arg_dict
   SET notes = 'Which alert tone to play. Left blank, a tone still plays — unless you give a Message instead.'
 WHERE cluster_id = 6 AND command_id = 64 AND name = 'Urgency' AND protocol = 'YoLink';

UPDATE cluster_command_arg_dict
   SET notes = 'Spoken aloud. On its own it speaks with no alert sound; add an Urgency to sound one first. Needs a configured TTS voice.'
 WHERE cluster_id = 6 AND command_id = 64 AND name = 'Message' AND protocol = 'Local';

UPDATE cluster_command_arg_dict
   SET notes = 'Spoken aloud by the hub. On its own it speaks with no tone; add an Urgency to sound one first.'
 WHERE cluster_id = 6 AND command_id = 64 AND name = 'Message' AND protocol = 'YoLink';

UPDATE cluster_command_arg_dict
   SET notes = 'Overrides the default volume in Server Config, for this one sound.'
 WHERE cluster_id = 6 AND command_id = 64 AND name = 'Volume' AND protocol = 'Local';
