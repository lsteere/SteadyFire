-- ============================================================================
-- 2021 — a noisemaker has one verb, and it is Play     (schema v2.21)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- ★ `On` AND `Play` ARE THE SAME ACT, and on a Local annunciator they are
-- already the same code path: `Local.sendClusterCommand` handles both in one
-- branch and On is documented there as "Play with everything defaulted". So the
-- routine editor was offering two spellings of one command, and the tell is that
-- the obvious fix — let Start choose a sound too — would have made it identical
-- to Play in every respect.
--
-- It existed because cluster 6 is the OnOff cluster. That decision is right and
-- stands: On/Off is the vocabulary that lets a group hold a siren and three
-- speakers and sound them from one action, and the ATTRIBUTE (Sounding/Silent)
-- is how a card knows a speaker is going. What did not follow, and was never
-- argued for, is that a person should also be shown an On COMMAND next to Play.
--
-- ⚠ SUPPRESSED, NOT DELETED, AND THE REASON IS NOT TIMIDITY. Generic code
-- resolves the 'On' command BY NAME to learn what "on" means for a cluster —
-- `DeviceService._isServiceOn` reads its result_value against the live
-- attribute, which is what keeps that check dictionary-driven instead of
-- hardcoding attribute ids. Drop the row and a Local annunciator reads as
-- permanently not-sounding. suppress_routine is honoured by every lister that
-- offers a command to a person (Routine, Endpoint, Node and Group all check it),
-- so this removes it from the editors and leaves the protocol primitive intact.
--
-- The service CARD needed nothing: it already draws one button per STATE with
-- the most specific command winning, so On and Play collapsed there long ago.
UPDATE cluster_command_dict
   SET suppress_routine = 1
 WHERE protocol = 'Local' AND cluster_id = 6 AND command_id = 1;   -- On

-- The one stored action that says On, on a Pi speaker, becomes what it always
-- meant. Behaviour is unchanged by construction — On took no arguments, and a
-- Play with no arguments is the same defaulted play — but leaving it would show
-- a command the editor can no longer offer, which reads as a broken row.
--
-- ⚠ SCOPED TO Local ON PURPOSE. The YoLink Siren also stores an `On` and it is
-- deliberately untouched: the Siren declares no ANN feature, so it has no Play
-- at all and On is the only verb it owns. See the note below.
UPDATE routine_action
   SET command = 'Play'
 WHERE command = 'On' AND target_cid LIKE 'Local.%';

-- ── What is NOT changed here, and why it is a separate decision ─────────────
-- The YoLink Siren (61008) declares no features, so it falls back to
-- ONOFF_FEATURES_DEFAULT = SW and owns On/Off/Toggle with no Play. The
-- SpeakerHub (61009) declares ANN and gets Play — plus an On it should not have,
-- because YoLink's On row has required_feature NULL and therefore lands on every
-- YoLink cluster-6 service including switches, outlets, valves and the garage
-- door.
--
-- Making all three noisemakers speak the same verb means giving the Siren a Play
-- and gating YoLink's On behind SW. That is correct and it is also a change that
-- touches every YoLink switch in the house, so it is not being smuggled in
-- beside this one.
