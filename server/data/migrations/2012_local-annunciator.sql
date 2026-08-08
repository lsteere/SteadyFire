-- ============================================================================
-- 2012 — this machine's speakers are services        (schema v2.12)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The dictionary rows for a third protocol, 'Local' — the machine the server is
-- running on. Its adapter surfaces one node (this box) with one endpoint per
-- configured audio device, so the Pi's speaker is commandable by a routine
-- exactly like the YoLink siren beside it, and both can sit in one group.
--
-- The whole point is a siren that still works when the cloud does not: a cut
-- fiber silences every YoLink device at the same instant it blinds every YoLink
-- sensor, and this is the only output left that we can still DECIDE to sound.
-- See docs/annunciators-and-sirens.md.

-- ── Which sound answers which urgency ───────────────────────────────────────
-- ⚠ A ROUTINE PICKS AN URGENCY, NOT A FILE. A group action sends ONE command
-- with ONE params object to every member (Routine._executeCommandOnGroup), and
-- members do not share a sound list — the Pi has alarm.wav, a YoLink SpeakerHub
-- has four built-in tones. A file name in that params object could only ever be
-- right for one member. So the canonical argument names how urgent the noise
-- is, and each annunciator answers it from what it actually has.
--
-- The ladder is LEVEL from shared/Severity.js (0 nominal, 1 notice, 2 serious,
-- 3 emergency) rather than a new vocabulary, because the product already owns
-- these four rungs and a parallel set would just be synonyms.
ALTER TABLE sound_library ADD COLUMN level integer NOT NULL DEFAULT 1;

UPDATE sound_library SET level = 3 WHERE sound_id = 'alarm';   -- EMERGENCY
UPDATE sound_library SET level = 1 WHERE sound_id = 'chime';   -- NOTICE

-- ── The cluster ─────────────────────────────────────────────────────────────
-- ★ ONE CLUSTER, NOT TWO. The earlier design gave annunciators a private
-- "Annunciator" cluster for Play/Stop alongside cluster 6 for state. Building
-- it showed the second cluster would have to carry an invented attribute purely
-- to exist — a cluster with no attributes is never indexed, so it could not
-- receive a command — and that attribute would duplicate the only state an
-- annunciator has: whether it is making a noise.
--
-- So On/Off carries all of it. The dictionaries are keyed by protocol, so
-- adding a command to cluster 6 for 'Local' says nothing about Matter's On/Off
-- and cannot leak into it. Off IS stop, which is also what makes a siren and a
-- speaker interchangeable inside one group.
INSERT INTO cluster_dict (protocol, cluster_id, revision, name, description, define, domain, is_common)
VALUES ('Local', 6, 6, 'On/Off',
        'Whether this output is currently making a noise, and the commands to start and stop it.',
        'ON_OFF_CLUSTER', 'General', 1);

-- OnOff means SOUNDING. Not writable directly: a sound starts by being played,
-- so the attribute is a report of what the player is doing, never a switch.
INSERT INTO attribute_dict
    (protocol, cluster_id, attribute_id, name, type, value_category, multiplier, "precision",
     is_writable, is_optional, is_nullable, suppress_watch, log_changes, suppress_routine, user_interactive)
VALUES ('Local', 6, 0, 'OnOff', 'boolean', 'mapped', 1, 0,
        0, 0, 0, 0, 1, 0, 1);

-- Off is Stop. On is Play with everything defaulted, so the two spellings are
-- one behaviour rather than two that must be kept in agreement.
--
-- result_* is what lets a write confirmation resolve without waiting for the
-- device to report back (see commanded-state control): Off lands on False, On
-- and Play land on True, Toggle inverts.
INSERT INTO cluster_command_dict
    (protocol, cluster_id, command_id, name, direction, is_optional, description,
     suppress_routine, result_attribute_id, result_type, result_value)
VALUES
    ('Local', 6,  0, 'Off',    'client', 0, 'Stop whatever this output is playing.',              0, 0, 'static',   'False'),
    ('Local', 6,  1, 'On',     'client', 1, 'Sound this output with its default alert.',          0, 0, 'static',   'True'),
    ('Local', 6,  2, 'Toggle', 'client', 1, 'Start sounding, or stop if already sounding.',       0, 0, 'inverted', NULL),
    ('Local', 6, 64, 'Play',   'client', 1, 'Sound this output — choose the urgency, speak a message, set how long.', 0, 0, 'static', 'True');

-- ── Play's arguments ────────────────────────────────────────────────────────
-- Every one of these already renders in the routine editor with no client work:
-- _buildArgList maps char_string to a text field, elapsed_s and int8u to
-- integers, percent to a percent control, and an enum to a picklist built from
-- cluster_type_value_dict below.
--
-- ⚠ DURATION AND REPEAT ARE NOT ALTERNATIVES, they answer for different sounds.
-- Looping is a property of the SOUND (sound_library.is_loopable): a siren was
-- authored to loop seamlessly and can honestly run for ten minutes, a two-strike
-- chime cannot and would just seam its strike every cycle. Duration applies to
-- the first, repeat to the second, and a duration on a non-loopable sound is
-- ignored rather than rejected — see shared/Audio.js.
INSERT INTO cluster_command_arg_dict
    (protocol, cluster_id, command_id, argument_id, name, type, min_value, max_value, is_optional, notes)
VALUES
    ('Local', 6, 64, 0, 'Urgency',  'UrgencyEnum',  NULL,  NULL, 1, 'Which alert sound to use. Each output answers from what it has.'),
    ('Local', 6, 64, 1, 'Message',  'char_string',  NULL,  NULL, 1, 'Spoken aloud after the alert sound. Needs a configured TTS voice.'),
    ('Local', 6, 64, 2, 'Volume',   'percent',       '0',  '100', 1, 'Overrides the default volume for this one sound.'),
    ('Local', 6, 64, 3, 'Duration', 'elapsed_s',     '1', '3600', 1, 'How long to keep sounding. Loopable sounds only.'),
    ('Local', 6, 64, 4, 'Repeat',   'int8u',         '1',   '10', 1, 'How many times to play. Sounds that do not loop.');

INSERT INTO cluster_type_def_dict (protocol, cluster_id, type, type_kind, base_type)
VALUES ('Local', 6, 'UrgencyEnum', 'enum', 'int8u');

-- item_id IS the LEVEL value from shared/Severity.js — deliberately, so no
-- lookup table stands between the picklist and the ladder the rest of the
-- system already compares against.
INSERT INTO cluster_type_value_dict (protocol, cluster_id, type, item_id, name, notes)
VALUES
    ('Local', 6, 'UrgencyEnum', 0, 'Nominal',   'Nothing wrong — an acknowledgement.'),
    ('Local', 6, 'UrgencyEnum', 1, 'Notice',    'Worth knowing, not worth interrupting for.'),
    ('Local', 6, 'UrgencyEnum', 2, 'Serious',   'Needs a human reasonably soon.'),
    ('Local', 6, 'UrgencyEnum', 3, 'Emergency', 'Act now. Interrupts anything already sounding.');

-- ── The service type ────────────────────────────────────────────────────────
-- 61009 continues the private range (61006 GarageDoor, 61007 Valve, 61008
-- Siren). Ids there are ours and mean nothing on any wire.
--
-- service_image is NULL for the same reason the Siren's is — artwork later.
INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, scope, superset,
     primary_cluster_id, service_image, icon_always_hot,
     primary_attribute_id, identity_attribute_id)
VALUES
    ('Local', 61009, 'Annunciator', 'Simple', 'Endpoint', NULL,
     6, NULL, 0,
     0, 0);

INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('Local', 61009, 6, 1, 1);
