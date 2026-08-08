-- ============================================================================
-- 2013 — the SpeakerHub is an annunciator too              (schema v2.13)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The second annunciator, and the test of whether the model built for the Pi's
-- speakers (migration 2012) is honest or just a wrapper around aplay. Same
-- cluster, same command, same urgency ladder — a different box making the
-- noise. With this and server/data/yolink/types/SpeakerHub.json, one Group can
-- hold the Siren, both Pi outputs and the SpeakerHub, and one routine action
-- sounds all four.
--
-- ★ MATTER AGREES WITH THE CLUSTER CHOICE. Matter's own Speaker device type
-- (0x0022) requires Identify, On/Off, LevelControl and Descriptor — no media
-- cluster at all. MediaPlayback (0x0506) is a content TRANSPORT (StartTime,
-- Duration, SampledPosition, PlaybackSpeed, audio/text tracks) that ships on
-- video players; its Play means "resume the current content", and Pause is
-- mandatory there. An annunciator has no content, no playhead and nothing to
-- pause. Volume is the one thing Matter puts elsewhere — LevelControl — and
-- that is where it will go (see the Volume note below), not here.

-- ── Which cluster-6 endpoints are annunciators ──────────────────────────────
-- ⚠ COMMANDS ARE KEYED BY PROTOCOL AND CLUSTER, NOT BY SERVICE TYPE. Adding
-- Play to YoLink's cluster 6 offers it on EVERY YoLink On/Off service — the
-- Siren, the Outlet, the Dimmer, the water valve, the garage door — because
-- every command lister (Endpoint/Node/Group/Routine + getStateCommandsByAttribute)
-- filters on exactly one thing: required_feature against the cluster's live
-- FeatureMap. So that is the gate used here, rather than a new mechanism.
--
-- The bits split cluster 6 into its two honest kinds:
--   SW  — a switch. On, Off and Toggle all mean something.
--   ANN — an annunciator. It can be told to make a noise.
--
-- ★ SW IS THE DEFAULT, DECLARED NOWHERE. YoLink.js gives every cluster-6
-- endpoint SW unless its definition names features (see ONOFF_FEATURES_DEFAULT),
-- so the five existing type files are untouched and none of them can lose its
-- Off button to a forgotten line. Only the exception is explicit: SpeakerHub.json
-- declares ANN, and by not declaring SW it says the thing that is actually true
-- of it — YoLink documents NO WAY TO STOP A SPEAKERHUB (getState/setWiFi/
-- playAudio/setOption, re-read 2026-08-08). A dead Stop button is worse than an
-- absent one, so the hub simply does not offer one until a probe finds a real
-- stop; see docs/annunciators-and-sirens.md §5.3.
INSERT INTO cluster_bit_dict (protocol, cluster_id, bit_position, code, name, summary, is_provisional)
VALUES
    ('YoLink', 6, 0, 'SW',  'Switch',
     'On, Off and Toggle each act on this service.', 0),
    ('YoLink', 6, 1, 'ANN', 'Annunciator',
     'This service exists to make a noise, and can be told which noise to make.', 0);

-- Off and Toggle become switch-only. Every existing YoLink cluster-6 service
-- gets SW by default, so nothing changes for any of them.
UPDATE cluster_command_dict
   SET required_feature = 'SW'
 WHERE protocol = 'YoLink' AND cluster_id = 6 AND name IN ('Off', 'Toggle');

-- On stays ungated: it means "on" to a switch and "sound the default alert" to
-- an annunciator, which is one behaviour with two spellings — the same reading
-- migration 2012 gave it for the Pi.
INSERT INTO cluster_command_dict
    (protocol, cluster_id, command_id, name, direction, is_optional, description,
     required_feature, suppress_routine, result_attribute_id, result_type, result_value)
VALUES
    ('YoLink', 6, 64, 'Play', 'client', 1,
     'Sound this output — choose the urgency, speak a message.',
     'ANN', 0, 0, 'static', 'True');

-- ── Play's arguments ────────────────────────────────────────────────────────
-- Deliberately a SUBSET of the Local annunciator's (migration 2012), with the
-- same names, types and ranges for the ones it does have. A group action sends
-- ONE params object to every member, so a Pi speaker and a SpeakerHub in one
-- group must read the same keys; a member that has no answer for a key ignores
-- it rather than failing the play.
--
-- NO DURATION. Duration belongs to loopable sounds, and the hub's four tones
-- are all one-shot notification tones — this is the case migration 2012's
-- comment predicted, where the Pi-vs-SpeakerHub "mismatch" turns out to be a
-- difference between kinds of SOUND, not between devices.
--
-- NO VOLUME — YET, AND NOT HERE. SpeakerHub.playAudio takes a volume, but the
-- docs give it no range: YoLink's own scales elsewhere run 0-3 (LockV2
-- soundLevel) and 0-5 (IPCamera), so sending a percent could ask for 50 and get
-- maximum. Omitting it uses the device's own global volume, which is the
-- documented default and the one reading that cannot surprise a sleeping house.
-- Volume then arrives as LevelControl (cluster 8) where Matter's Speaker type
-- puts it, with MinLevel/MaxLevel to state the device's real scale — Phase 7,
-- alongside setOption.
INSERT INTO cluster_command_arg_dict
    (protocol, cluster_id, command_id, argument_id, name, type, min_value, max_value, is_optional, notes)
VALUES
    ('YoLink', 6, 64, 0, 'Urgency', 'UrgencyEnum', NULL, NULL, 1, 'Which alert tone to use. Each output answers from what it has.'),
    ('YoLink', 6, 64, 1, 'Message', 'char_string', NULL, NULL, 1, 'Spoken aloud by the hub after the tone.'),
    ('YoLink', 6, 64, 2, 'Repeat',  'int8u',        '1',  '10', 1, 'How many times to play.');

-- The same four rungs as the Local annunciator, and for the same reason: the
-- item_id IS the LEVEL value from shared/Severity.js, so no lookup stands
-- between the picklist and the ladder the rest of the system compares against.
-- The hub's four built-in tones line up with it almost exactly:
--   Nominal -> Tip, Notice -> Warn, Serious -> Alert, Emergency -> Emergency.
INSERT INTO cluster_type_def_dict (protocol, cluster_id, type, type_kind, base_type)
VALUES ('YoLink', 6, 'UrgencyEnum', 'enum', 'int8u');

INSERT INTO cluster_type_value_dict (protocol, cluster_id, type, item_id, name, notes)
VALUES
    ('YoLink', 6, 'UrgencyEnum', 0, 'Nominal',   'Nothing wrong — an acknowledgement.'),
    ('YoLink', 6, 'UrgencyEnum', 1, 'Notice',    'Worth knowing, not worth interrupting for.'),
    ('YoLink', 6, 'UrgencyEnum', 2, 'Serious',   'Needs a human reasonably soon.'),
    ('YoLink', 6, 'UrgencyEnum', 3, 'Emergency', 'Act now.');

-- ── The service type ────────────────────────────────────────────────────────
-- 61009 is the SAME id the Local annunciator uses, on purpose: the dictionaries
-- are keyed by (protocol, endpoint_type_id), so one number can mean one concept
-- across protocols instead of two numbers meaning "Annunciator" in two places.
--
-- The SpeakerHub is also the LoRa bridge every other YoLink device reports
-- through, so its going offline means far more than losing a speaker. That
-- relationship is deliberately NOT modelled here — a service says what it does,
-- and inventing a bridge dependency to hang off it would be a second, weaker
-- copy of what HealthMonitor already reports about the adapter.
--
-- service_image NULL for the same reason as the Siren's: artwork comes later.
INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, scope, superset,
     primary_cluster_id, service_image, icon_always_hot,
     primary_attribute_id, identity_attribute_id)
VALUES
    ('YoLink', 61009, 'Annunciator', 'Simple', 'Endpoint', NULL,
     6, NULL, 0,
     0, 0);

-- OnOff only. The hub reports version, wifi, eth and options — nothing about a
-- battery (it is mains powered) and no loraInfo of its own (it IS the LoRa
-- bridge), so declaring cluster 47 or 54 here would promise readings that can
-- never arrive.
INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 61009, 6, 1, 1);
