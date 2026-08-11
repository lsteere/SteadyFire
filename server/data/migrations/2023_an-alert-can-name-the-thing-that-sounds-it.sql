-- ============================================================================
-- 2023 — an alert can name the thing that sounds it          (schema v2.23)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- ★ WHAT AN ALERT COULD NOT SAY UNTIL NOW. Phase 6 taught alerts to sound
-- through an annunciator SERVICE instead of opening the sound card behind its
-- back, and it worked out which service to use rather than storing one:
-- `audio_device_id` (else config `default_audio_device`) names a Pi output, and
-- the Local adapter derives that output's endpoint from the same id. Derived
-- beats migrated, and that reasoning still holds — for a Pi.
--
-- It cannot reach anything else. A SpeakerHub is not an entry in
-- `config.audio_devices` and never will be; it is a YoLink device with its own
-- node, and no value of `audio_device_id` resolves to it. Nor can a GROUP be
-- named, which is the gap that showed: the user has since built an "All
-- Annunciators" group and a favourite that silences it, so the house can be
-- sounded from a card and from a routine — but not by an alert, the one caller
-- whose whole job is to make sure somebody hears.
--
-- ★ NULL KEEPS TODAY'S BEHAVIOUR EXACTLY. No row is written by this migration
-- and none needs to be: NULL still means "derive it", the derivation is
-- untouched, and every existing audio action keeps sounding on the output it
-- already sounds on. This column is only consulted when a human has picked
-- something, which is the only time there is an answer that could not have been
-- worked out. `audio_device_id` therefore stays, and stays meaningful — it is
-- also what the DIRECT fallback path uses when there is no annunciator service
-- to delegate to at all, and that path must keep working.
--
-- ⚠ IT HOLDS A cid, AND A cid CAN NAME A GROUP. Same two forms
-- `routine_action.target_cid` accepts, deliberately spelled the same way, so a
-- person choosing where a sound goes chooses from one kind of list wherever
-- they are standing. `shared/cid.js isGroupCid` is what tells the two apart.
--
-- ⚠ ITS DELETE POLICY IS null_out, NOT flag. Registered in CidReferences.js.
-- Deleting the speaker an alert names must never leave the alert unable to
-- speak: clearing the pointer drops it back to the derived default, which is a
-- working speaker. A `flag` would be the tidier bookkeeping and would mark the
-- alert broken — and a broken alert is a silent one. Every failure mode in this
-- phase has to fall towards audible.

ALTER TABLE alert_action ADD COLUMN target_cid TEXT;

-- The picker behind that column asks the server what can sound, because the
-- rule ("declares a Play its FeatureMap allows") is the one every other lister
-- already applies and must not be copied into the client. Reading a list of
-- speakers is `read`, the same capability notification.sound.list carries;
-- CHOOSING one is part of alert.action.upsert, which is already watch.author.
INSERT INTO authz_command (command, capability)
VALUES ('notification.annunciator.list', 'read')
ON CONFLICT (command) DO NOTHING;
