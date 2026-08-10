-- ============================================================================
-- 2020 — the sounds directory is the library            (schema v2.20)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- A Pi annunciator now names the SOUND it plays, chosen from the files actually
-- sitting in sounds_dir, instead of naming an urgency that something else then
-- had to turn back into a file.
--
-- ★ THIS IS Local ONLY. A YoLink SpeakerHub has four tones burned into it and no
-- filesystem, so its Play keeps the Urgency enum untouched below; the YoLink
-- siren takes no argument at all. A group holding a mix still works and needs no
-- rule to say so — the hub finds no Urgency in a params object carrying a Sound,
-- reads the default rung, and sounds its own tone while the Pi plays the file.

-- ── 1. Play's argument is a sound, not a rung ───────────────────────────────
-- char_string because the value IS the filename. The picklist does not come
-- from cluster_type_value_dict: a dictionary can enumerate four fixed tones but
-- not a directory a user changes by dropping a .wav into it, so the options are
-- supplied live by Local.getArgOptions and the declared type only says how the
-- value travels. See ProtocolAdapter.getArgOptions.
UPDATE cluster_command_arg_dict
   SET name  = 'Sound',
       type  = 'char_string',
       notes = 'Which sound to play. The files in the server''s sounds folder.'
 WHERE protocol = 'Local' AND cluster_id = 6 AND command_id = 64 AND name = 'Urgency';

UPDATE cluster_command_dict
   SET description = 'Sound this output — choose the sound, speak a message, set how long.'
 WHERE protocol = 'Local' AND cluster_id = 6 AND command_id = 64;

-- Local's copy of the enum has no reader left. YoLink's rows are a separate
-- protocol and are deliberately NOT touched.
DELETE FROM cluster_type_value_dict
 WHERE protocol = 'Local' AND cluster_id = 6 AND type = 'UrgencyEnum';
DELETE FROM cluster_type_def_dict
 WHERE protocol = 'Local' AND cluster_id = 6 AND type = 'UrgencyEnum';

-- ── 2. Drop the library, and the foreign key that was the argument for it ───
-- ⚠ THE FK IS WHY THIS IS A TABLE REBUILD AND NOT A DROP. alert_action declares
-- `sound_id REFERENCES sound_library(sound_id) ON DELETE SET NULL`, and SQLite
-- cannot drop a constraint in place. Dropping the parent alone would leave the
-- constraint pointing at a table that does not exist: with `PRAGMA foreign_keys
-- = ON` (SQLite.js sets it on every connection) the next INSERT carrying a
-- sound_id fails with "no such table: main.sound_library" — a break that would
-- surface the first time somebody edited an alert, not here where it can be
-- seen.
--
-- ★ AND THAT FK IS THE WHOLE CASE FOR DELETING THE TABLE. It protected against
-- a library ROW disappearing, which only a hand-edit of the database could
-- cause, while the failure that actually happens — somebody deleting the FILE —
-- passed through it untouched. It guarded the impossible case and permitted the
-- real one. What is left of the table after that is a name derivable from the
-- filename and an is_loopable flag now carried by the `_loop` marker in the
-- filename itself, so the file describes itself wherever it is copied and there
-- is no import step between dropping a .wav in and being able to play it.
--
-- ★ AND IT HAS TO HAPPEN BEFORE THE VALUES CHANGE, not after. Rewriting a
-- sound_id to 'chime.wav' while the old constraint is still in force is an
-- instant FOREIGN KEY violation — 'chime' is a sound_library row, 'chime.wav'
-- is not. The live database would not have caught it (every sound_id there is
-- NULL); the seeded schema the test suite builds from this stream does, which
-- is exactly what that test is for.
--
-- First rebuild in this migration stream. The replacement is the live schema
-- verbatim minus the one constraint: same columns, same order, same defaults,
-- same PK, both other FKs kept.
CREATE TABLE alert_action_new (
    action_id text NOT NULL,
    alert_id text NOT NULL,
    action_type text NOT NULL,
    target_users text,
    user_id text,
    sound_type text,
    sound_id text,
    volume integer,
    enabled integer DEFAULT 1 NOT NULL,
    target_role text,
    audio_device_id text,
    subject_template text,
    CONSTRAINT alert_action_pkey PRIMARY KEY (action_id),
    CONSTRAINT alert_action_alert_id_fkey FOREIGN KEY (alert_id) REFERENCES alert_(alert_id) ON DELETE CASCADE,
    CONSTRAINT alert_action_user_id_fkey FOREIGN KEY (user_id) REFERENCES user_account(user_id) ON DELETE SET NULL
);

INSERT INTO alert_action_new
    (action_id, alert_id, action_type, target_users, user_id, sound_type,
     sound_id, volume, enabled, target_role, audio_device_id, subject_template)
SELECT
     action_id, alert_id, action_type, target_users, user_id, sound_type,
     sound_id, volume, enabled, target_role, audio_device_id, subject_template
  FROM alert_action;

DROP TABLE alert_action;
ALTER TABLE alert_action_new RENAME TO alert_action;

-- ── 3. Alert actions name a file too ────────────────────────────────────────
-- 'chime' and 'alarm' were sound_library row ids that migration 2011 made equal
-- to the shorthand alert_action already stored. They become the filenames they
-- always stood for. Checked against the live database: 18 rows are 'chime', 7
-- are 'tts', 12 are neither, and sound_id has never been used by a single row.
UPDATE alert_action
   SET sound_type = 'file',
       sound_id   = 'chime.wav'
 WHERE sound_type = 'chime';

UPDATE alert_action
   SET sound_type = 'file',
       sound_id   = 'alarm.wav'
 WHERE sound_type = 'alarm';

-- Any row that already used the explicit form carries a bare id; give it the
-- extension so there is ONE spelling of a sound everywhere.
UPDATE alert_action
   SET sound_id = sound_id || '.wav'
 WHERE sound_type = 'file' AND sound_id IS NOT NULL AND sound_id NOT LIKE '%.wav';

DROP TABLE sound_library;
