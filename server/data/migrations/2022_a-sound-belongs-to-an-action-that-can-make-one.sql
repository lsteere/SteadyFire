-- ============================================================================
-- 2022 — a sound belongs to an action that can make one     (schema v2.22)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- ★ THE VALUES THIS CLEARS WERE NEVER READ BY ANYTHING. `Notification._dispatch`
-- picks ONE sender per action_type, and only the 'audio' sender looks at
-- sound_type/sound_id. `postAppNotification` and the email sender have no
-- speaker to send to and never open those columns. Yet in the live database 15
-- app_notification rows and 3 email rows each carried its own copy of
-- 'chime.wav' — a sound named eighteen times and played zero.
--
-- ⚠ HOW THIS COST REAL TIME, because the point is not the wasted bytes.
-- Migration 2020 changed what a sound is NAMED and dutifully rewrote all
-- eighteen of those dead values, which made them look load-bearing to everyone
-- who read them afterwards — including a search for "where does the sound come
-- from" that then answered with rows nothing plays. Data on a row that cannot
-- use it is not merely inert; it is a decoy, and it survives precisely because
-- migrations keep it current.
--
-- ★ AND WHY THE FIX IS NULL RATHER THAN A BETTER DEFAULT. NULL now MEANS
-- something: `_lookupSound` reads it as "the sound configured for this house"
-- (`Notification.defaultSound()`, from config `default_sound`). So an audio
-- action that names no sound follows the setting, and changing that setting
-- changes what the house sounds — which is what eighteen literal copies of
-- 'chime.wav' were preventing. One place to change, and the rows that DO name a
-- sound are the ones that meant to.
--
-- ⚠ ONLY THE NON-AUDIO ROWS ARE TOUCHED, AND sound_type IS LEFT ALONE ON THE
-- REST. It is tempting to also clear sound_type on audio rows that named no
-- file — the state that used to fail with "Sound not found in ./sounds: file" —
-- but that column is the KIND, and both its values say something: 'file' means
-- make a noise, 'tts' means speak. Blanking it would replace a stale value with
-- an ambiguous one, on rows that no longer misbehave anyway now that the
-- name-or-kind fallback in `_lookupSound` is gone. Zero rows in the live
-- database are in that state; the bug was reachable only through the editor.

-- Scoped by action_type rather than by value: it is the row's TYPE that makes
-- the column meaningless, not which sound happens to be sitting in it. An
-- app_notification row added tomorrow with 'alarm.wav' is the same mistake.
UPDATE alert_action
   SET sound_type = NULL,
       sound_id   = NULL
 WHERE action_type <> 'audio'
   AND (sound_type IS NOT NULL OR sound_id IS NOT NULL);
