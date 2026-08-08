-- ============================================================================
-- 2011 — the sound library is THE list of sounds        (schema v2.11)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- sound_library has been empty since it was created, because the only two
-- sounds that exist were never in it: `sound_type: 'chime' | 'alarm'` built a
-- path out of the sounds directory and played the file directly, BESIDE the
-- library rather than through it. So a sound had two ways to be named, and the
-- library was a table describing none of the sounds the system actually owns.
--
-- That has to end before the annunciator service lands, because a service is
-- asked "what can you play?" and must answer from ONE list. A shipped sound
-- missing from that list would be playable by an alert and invisible to a
-- routine — the same sound, present or absent depending on which screen you
-- were standing on.
--
-- ★ THE SHORTHAND IS THE ROW ID. sound_id is 'chime' and 'alarm' — the exact
-- strings alert_action.sound_type already stores — so resolving the shorthand
-- becomes SOUNDS.get(sound_type) and no path is ever constructed. The two
-- spellings converge on one lookup instead of being kept in agreement by hand.
--
-- file_path is RELATIVE. sounds_dir is configurable and differs between a repo
-- checkout and an installed release, so an absolute path baked in here would be
-- wrong on most machines. Notification resolves a relative path against
-- sounds_dir and leaves an absolute one alone, which is also what lets a user
-- add a sound from anywhere on disk later.
ALTER TABLE sound_library ADD COLUMN is_loopable integer NOT NULL DEFAULT 0;

-- ⚠ LOOPING IS A PROPERTY OF THE SOUND, NOT OF THE REQUEST — and this column is
-- where that fact lives. alarm.wav was authored to loop (continuous phase,
-- faded edges), so it can honestly run for ten minutes; chime.wav is a
-- two-strike bell that would just replay its strike with a seam every cycle.
-- A duration is offered for the first and ignored for the second. See
-- shared/Audio.js and docs/annunciators-and-sirens.md.
--
-- category 'system' marks the sounds that ship WITH the product: they are not
-- user uploads, they are referenced by seeded alerts, and nothing should offer
-- to delete them. Both are original synthesized audio created for this project
-- (see server/sounds/README.md) and carry its licence.
INSERT INTO sound_library (sound_id, name, file_path, category, is_active, is_loopable)
VALUES
    ('chime', 'Chime', 'chime.wav', 'system', 1, 0),
    ('alarm', 'Alarm', 'alarm.wav', 'system', 1, 1);
