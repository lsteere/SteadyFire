-- ============================================================================
-- 5021 — Every sound has a cid                                    (schema v5.21)
-- Hand-written schema + data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A sound was named by its filename everywhere it was stored, and a name that
-- can change is no identity: renaming one broke every routine that played it,
-- and nothing could answer "what uses this sound?" before it was deleted. Each
-- sound is a row with a cid now, and what a routine stores is the cid.
--
--   name         what a person sees, and may change (unique, case aside)
--   file_path    where the file is, relative to its library — storage only
--   source       'shipped' (server/sounds, in the release) or 'house'
--                (<prefix>/sounds, the house's own, kept across updates)
--   heading      the heading it is listed under (attention … wake, mine)
--   is_loopable  plays for a Duration rather than a count
--   is_missing   the row's file is not on disk; it plays the default instead
--
-- The shipped sounds are seeded here with FIXED cids, so every install agrees
-- and a later migration can name one. A sound added to server/sounds needs a
-- row in a migration; a file found with no row is registered at boot (any cid).
--
-- Then every stored filename is rewritten to its cid: a step's Sound argument,
-- and an answer on a link or a Run Routine step. config.json's default_sound,
-- and any name of a house sound copied in by hand, are converted at boot by
-- Sound.js — SQL cannot reach the one, and the other has no row until the scan.

CREATE TABLE sound (
    sound_cid   text    NOT NULL,
    name        text    NOT NULL,
    file_path   text    NOT NULL,
    source      text    NOT NULL,
    heading     text    NOT NULL,
    is_loopable integer DEFAULT 0 NOT NULL,
    is_missing  integer DEFAULT 0 NOT NULL,
    created_at  text    NOT NULL,
    CONSTRAINT sound_pkey PRIMARY KEY (sound_cid)
);
CREATE UNIQUE INDEX sound_file_ux ON sound (source, file_path);
CREATE UNIQUE INDEX sound_name_ux ON sound (lower(name));

INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b75-7fbb-9903-fca5010312d2', 'Chime', '10_attention/chime.wav', 'shipped', 'attention', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b7d-7c4e-a671-cf598850e79e', 'Ping', '10_attention/ping.wav', 'shipped', 'attention', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b7d-7679-9f26-e74c2e9e6c88', 'Two notes up', '10_attention/two_note_up.wav', 'shipped', 'attention', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b7e-7bb7-989a-6ad9542bb255', 'Two notes down', '10_attention/two_note_down.wav', 'shipped', 'attention', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b7e-7d6f-be4b-caead2a995a0', 'Marimba', '10_attention/marimba.wav', 'shipped', 'attention', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b7e-7700-91a9-b0ad082e51a0', 'Soft bell', '10_attention/soft_bell.wav', 'shipped', 'attention', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b7e-7647-8591-68bd5d246d26', 'Door bell', '20_arrival/door_bell.wav', 'shipped', 'arrival', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b7e-7e6a-a963-297ebc164cef', 'Ding-dong', '20_arrival/ding_dong.wav', 'shipped', 'arrival', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b7e-7c1a-9d15-4fac7a5f3405', 'Three-note doorbell', '20_arrival/three_note_doorbell.wav', 'shipped', 'arrival', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b7e-7e2f-8f18-afa85ed3d8c5', 'Westminster chimes', '20_arrival/westminster.wav', 'shipped', 'arrival', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b7e-72a3-af17-8d9a5d2d7164', 'Done', '30_confirmation/done.wav', 'shipped', 'confirmation', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b80-7f31-9969-75e3d49b0f44', 'Didn''t work', '30_confirmation/failed.wav', 'shipped', 'confirmation', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-74fd-863c-3f9f3b78aa58', 'Beep', '30_confirmation/beep.wav', 'shipped', 'confirmation', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-710f-9296-d6fb65cfa2c8', 'Double beep', '30_confirmation/double_beep.wav', 'shipped', 'confirmation', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-762d-8043-132078c5062e', 'Triple beep', '30_confirmation/triple_beep.wav', 'shipped', 'confirmation', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-78c7-adff-c2dd1223c7f9', 'Pulse', '40_reminder/pulse_loop.wav', 'shipped', 'reminder', 1, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-7101-896d-4ab914b502c2', 'Tick-tock', '40_reminder/tick_loop.wav', 'shipped', 'reminder', 1, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-7c2a-b8da-4d69b5da0f19', 'Low horn', '50_warning/low_horn.wav', 'shipped', 'warning', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-7cd9-af8e-a1e0a2c03ed5', 'Buzzer', '50_warning/buzzer.wav', 'shipped', 'warning', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-779b-b0eb-fb764f35d47d', 'Pulsed tone', '50_warning/pulsed_tone.wav', 'shipped', 'warning', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-7d0e-b7b7-34733777571c', 'Alarm', '60_emergency/alarm.wav', 'shipped', 'emergency', 0, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-7b48-9645-1a69f649e4e0', 'Siren', '60_emergency/siren_loop.wav', 'shipped', 'emergency', 1, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-7870-9754-09645289e291', 'Yelp siren', '60_emergency/yelp_loop.wav', 'shipped', 'emergency', 1, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-726a-8007-e3fecae2d0c2', 'Hi-lo siren', '60_emergency/hi_lo_loop.wav', 'shipped', 'emergency', 1, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-7a00-9f4c-13e50a0cbd2b', 'Rising tones', '70_wake/rising_tones_loop.wav', 'shipped', 'wake', 1, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at) VALUES ('Sound.01a21684-6b81-7dad-8e36-db085187f227', 'Soft bells', '70_wake/soft_bells_loop.wav', 'shipped', 'wake', 1, 0, '2026-11-26T00:00:00.000Z') ON CONFLICT DO NOTHING;

-- The four that existed before this (chime, door bell, alarm, siren) are the
-- only names stored anywhere; the rest are mapped too, so nothing is missed.
UPDATE routine_action_arg SET value = CASE value
    WHEN 'chime.wav' THEN 'Sound.01a21684-6b75-7fbb-9903-fca5010312d2'
    WHEN 'ping.wav' THEN 'Sound.01a21684-6b7d-7c4e-a671-cf598850e79e'
    WHEN 'two_note_up.wav' THEN 'Sound.01a21684-6b7d-7679-9f26-e74c2e9e6c88'
    WHEN 'two_note_down.wav' THEN 'Sound.01a21684-6b7e-7bb7-989a-6ad9542bb255'
    WHEN 'marimba.wav' THEN 'Sound.01a21684-6b7e-7d6f-be4b-caead2a995a0'
    WHEN 'soft_bell.wav' THEN 'Sound.01a21684-6b7e-7700-91a9-b0ad082e51a0'
    WHEN 'door_bell.wav' THEN 'Sound.01a21684-6b7e-7647-8591-68bd5d246d26'
    WHEN 'ding_dong.wav' THEN 'Sound.01a21684-6b7e-7e6a-a963-297ebc164cef'
    WHEN 'three_note_doorbell.wav' THEN 'Sound.01a21684-6b7e-7c1a-9d15-4fac7a5f3405'
    WHEN 'westminster.wav' THEN 'Sound.01a21684-6b7e-7e2f-8f18-afa85ed3d8c5'
    WHEN 'done.wav' THEN 'Sound.01a21684-6b7e-72a3-af17-8d9a5d2d7164'
    WHEN 'failed.wav' THEN 'Sound.01a21684-6b80-7f31-9969-75e3d49b0f44'
    WHEN 'beep.wav' THEN 'Sound.01a21684-6b81-74fd-863c-3f9f3b78aa58'
    WHEN 'double_beep.wav' THEN 'Sound.01a21684-6b81-710f-9296-d6fb65cfa2c8'
    WHEN 'triple_beep.wav' THEN 'Sound.01a21684-6b81-762d-8043-132078c5062e'
    WHEN 'pulse_loop.wav' THEN 'Sound.01a21684-6b81-78c7-adff-c2dd1223c7f9'
    WHEN 'tick_loop.wav' THEN 'Sound.01a21684-6b81-7101-896d-4ab914b502c2'
    WHEN 'low_horn.wav' THEN 'Sound.01a21684-6b81-7c2a-b8da-4d69b5da0f19'
    WHEN 'buzzer.wav' THEN 'Sound.01a21684-6b81-7cd9-af8e-a1e0a2c03ed5'
    WHEN 'pulsed_tone.wav' THEN 'Sound.01a21684-6b81-779b-b0eb-fb764f35d47d'
    WHEN 'alarm.wav' THEN 'Sound.01a21684-6b81-7d0e-b7b7-34733777571c'
    WHEN 'siren_loop.wav' THEN 'Sound.01a21684-6b81-7b48-9645-1a69f649e4e0'
    WHEN 'yelp_loop.wav' THEN 'Sound.01a21684-6b81-7870-9754-09645289e291'
    WHEN 'hi_lo_loop.wav' THEN 'Sound.01a21684-6b81-726a-8007-e3fecae2d0c2'
    WHEN 'rising_tones_loop.wav' THEN 'Sound.01a21684-6b81-7a00-9f4c-13e50a0cbd2b'
    WHEN 'soft_bells_loop.wav' THEN 'Sound.01a21684-6b81-7dad-8e36-db085187f227'
    END
 WHERE value IN ('chime.wav', 'ping.wav', 'two_note_up.wav', 'two_note_down.wav', 'marimba.wav', 'soft_bell.wav', 'door_bell.wav', 'ding_dong.wav', 'three_note_doorbell.wav', 'westminster.wav', 'done.wav', 'failed.wav', 'beep.wav', 'double_beep.wav', 'triple_beep.wav', 'pulse_loop.wav', 'tick_loop.wav', 'low_horn.wav', 'buzzer.wav', 'pulsed_tone.wav', 'alarm.wav', 'siren_loop.wav', 'yelp_loop.wav', 'hi_lo_loop.wav', 'rising_tones_loop.wav', 'soft_bells_loop.wav') AND name = 'Sound';

UPDATE routine_action SET answer = CASE answer
    WHEN 'chime.wav' THEN 'Sound.01a21684-6b75-7fbb-9903-fca5010312d2'
    WHEN 'ping.wav' THEN 'Sound.01a21684-6b7d-7c4e-a671-cf598850e79e'
    WHEN 'two_note_up.wav' THEN 'Sound.01a21684-6b7d-7679-9f26-e74c2e9e6c88'
    WHEN 'two_note_down.wav' THEN 'Sound.01a21684-6b7e-7bb7-989a-6ad9542bb255'
    WHEN 'marimba.wav' THEN 'Sound.01a21684-6b7e-7d6f-be4b-caead2a995a0'
    WHEN 'soft_bell.wav' THEN 'Sound.01a21684-6b7e-7700-91a9-b0ad082e51a0'
    WHEN 'door_bell.wav' THEN 'Sound.01a21684-6b7e-7647-8591-68bd5d246d26'
    WHEN 'ding_dong.wav' THEN 'Sound.01a21684-6b7e-7e6a-a963-297ebc164cef'
    WHEN 'three_note_doorbell.wav' THEN 'Sound.01a21684-6b7e-7c1a-9d15-4fac7a5f3405'
    WHEN 'westminster.wav' THEN 'Sound.01a21684-6b7e-7e2f-8f18-afa85ed3d8c5'
    WHEN 'done.wav' THEN 'Sound.01a21684-6b7e-72a3-af17-8d9a5d2d7164'
    WHEN 'failed.wav' THEN 'Sound.01a21684-6b80-7f31-9969-75e3d49b0f44'
    WHEN 'beep.wav' THEN 'Sound.01a21684-6b81-74fd-863c-3f9f3b78aa58'
    WHEN 'double_beep.wav' THEN 'Sound.01a21684-6b81-710f-9296-d6fb65cfa2c8'
    WHEN 'triple_beep.wav' THEN 'Sound.01a21684-6b81-762d-8043-132078c5062e'
    WHEN 'pulse_loop.wav' THEN 'Sound.01a21684-6b81-78c7-adff-c2dd1223c7f9'
    WHEN 'tick_loop.wav' THEN 'Sound.01a21684-6b81-7101-896d-4ab914b502c2'
    WHEN 'low_horn.wav' THEN 'Sound.01a21684-6b81-7c2a-b8da-4d69b5da0f19'
    WHEN 'buzzer.wav' THEN 'Sound.01a21684-6b81-7cd9-af8e-a1e0a2c03ed5'
    WHEN 'pulsed_tone.wav' THEN 'Sound.01a21684-6b81-779b-b0eb-fb764f35d47d'
    WHEN 'alarm.wav' THEN 'Sound.01a21684-6b81-7d0e-b7b7-34733777571c'
    WHEN 'siren_loop.wav' THEN 'Sound.01a21684-6b81-7b48-9645-1a69f649e4e0'
    WHEN 'yelp_loop.wav' THEN 'Sound.01a21684-6b81-7870-9754-09645289e291'
    WHEN 'hi_lo_loop.wav' THEN 'Sound.01a21684-6b81-726a-8007-e3fecae2d0c2'
    WHEN 'rising_tones_loop.wav' THEN 'Sound.01a21684-6b81-7a00-9f4c-13e50a0cbd2b'
    WHEN 'soft_bells_loop.wav' THEN 'Sound.01a21684-6b81-7dad-8e36-db085187f227'
    END
 WHERE answer IN ('chime.wav', 'ping.wav', 'two_note_up.wav', 'two_note_down.wav', 'marimba.wav', 'soft_bell.wav', 'door_bell.wav', 'ding_dong.wav', 'three_note_doorbell.wav', 'westminster.wav', 'done.wav', 'failed.wav', 'beep.wav', 'double_beep.wav', 'triple_beep.wav', 'pulse_loop.wav', 'tick_loop.wav', 'low_horn.wav', 'buzzer.wav', 'pulsed_tone.wav', 'alarm.wav', 'siren_loop.wav', 'yelp_loop.wav', 'hi_lo_loop.wav', 'rising_tones_loop.wav', 'soft_bells_loop.wav');

UPDATE action SET answer = CASE answer
    WHEN 'chime.wav' THEN 'Sound.01a21684-6b75-7fbb-9903-fca5010312d2'
    WHEN 'ping.wav' THEN 'Sound.01a21684-6b7d-7c4e-a671-cf598850e79e'
    WHEN 'two_note_up.wav' THEN 'Sound.01a21684-6b7d-7679-9f26-e74c2e9e6c88'
    WHEN 'two_note_down.wav' THEN 'Sound.01a21684-6b7e-7bb7-989a-6ad9542bb255'
    WHEN 'marimba.wav' THEN 'Sound.01a21684-6b7e-7d6f-be4b-caead2a995a0'
    WHEN 'soft_bell.wav' THEN 'Sound.01a21684-6b7e-7700-91a9-b0ad082e51a0'
    WHEN 'door_bell.wav' THEN 'Sound.01a21684-6b7e-7647-8591-68bd5d246d26'
    WHEN 'ding_dong.wav' THEN 'Sound.01a21684-6b7e-7e6a-a963-297ebc164cef'
    WHEN 'three_note_doorbell.wav' THEN 'Sound.01a21684-6b7e-7c1a-9d15-4fac7a5f3405'
    WHEN 'westminster.wav' THEN 'Sound.01a21684-6b7e-7e2f-8f18-afa85ed3d8c5'
    WHEN 'done.wav' THEN 'Sound.01a21684-6b7e-72a3-af17-8d9a5d2d7164'
    WHEN 'failed.wav' THEN 'Sound.01a21684-6b80-7f31-9969-75e3d49b0f44'
    WHEN 'beep.wav' THEN 'Sound.01a21684-6b81-74fd-863c-3f9f3b78aa58'
    WHEN 'double_beep.wav' THEN 'Sound.01a21684-6b81-710f-9296-d6fb65cfa2c8'
    WHEN 'triple_beep.wav' THEN 'Sound.01a21684-6b81-762d-8043-132078c5062e'
    WHEN 'pulse_loop.wav' THEN 'Sound.01a21684-6b81-78c7-adff-c2dd1223c7f9'
    WHEN 'tick_loop.wav' THEN 'Sound.01a21684-6b81-7101-896d-4ab914b502c2'
    WHEN 'low_horn.wav' THEN 'Sound.01a21684-6b81-7c2a-b8da-4d69b5da0f19'
    WHEN 'buzzer.wav' THEN 'Sound.01a21684-6b81-7cd9-af8e-a1e0a2c03ed5'
    WHEN 'pulsed_tone.wav' THEN 'Sound.01a21684-6b81-779b-b0eb-fb764f35d47d'
    WHEN 'alarm.wav' THEN 'Sound.01a21684-6b81-7d0e-b7b7-34733777571c'
    WHEN 'siren_loop.wav' THEN 'Sound.01a21684-6b81-7b48-9645-1a69f649e4e0'
    WHEN 'yelp_loop.wav' THEN 'Sound.01a21684-6b81-7870-9754-09645289e291'
    WHEN 'hi_lo_loop.wav' THEN 'Sound.01a21684-6b81-726a-8007-e3fecae2d0c2'
    WHEN 'rising_tones_loop.wav' THEN 'Sound.01a21684-6b81-7a00-9f4c-13e50a0cbd2b'
    WHEN 'soft_bells_loop.wav' THEN 'Sound.01a21684-6b81-7dad-8e36-db085187f227'
    END
 WHERE answer IN ('chime.wav', 'ping.wav', 'two_note_up.wav', 'two_note_down.wav', 'marimba.wav', 'soft_bell.wav', 'door_bell.wav', 'ding_dong.wav', 'three_note_doorbell.wav', 'westminster.wav', 'done.wav', 'failed.wav', 'beep.wav', 'double_beep.wav', 'triple_beep.wav', 'pulse_loop.wav', 'tick_loop.wav', 'low_horn.wav', 'buzzer.wav', 'pulsed_tone.wav', 'alarm.wav', 'siren_loop.wav', 'yelp_loop.wav', 'hi_lo_loop.wav', 'rising_tones_loop.wav', 'soft_bells_loop.wav');
