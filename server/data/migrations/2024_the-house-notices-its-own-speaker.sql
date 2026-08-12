-- ============================================================================
-- 2024 — the house notices its own speaker                   (schema v2.24)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- ★ WHAT WAS NOT BEING WATCHED. HealthMonitor covers network, database,
-- bluetooth, matter, border_router, yolink and email. Every one of those is
-- cloud- or radio-bound. The one output that is neither — the speaker plugged
-- into this machine — had no pip, no alert and no way to report itself, so an
-- unplugged USB speaker read as a healthy service indefinitely: the adapter's
-- endpoints come from `config.audio_devices`, and a config entry does not stop
-- existing when the hardware does.
--
-- That is the wrong thing to be blind to, and specifically the wrong ONE. The
-- whole argument for the Local adapter (docs/annunciators-and-sirens.md) is
-- that a cut fiber silences every YoLink device and blinds every sensor in the
-- same instant, leaving the Pi speaker as the only output the house can still
-- decide to sound. A silent speaker is discovered on the night it was needed
-- unless something goes looking, and now `local_audio` does — every health tick,
-- against what ALSA actually reports.
--
-- ★ WHY IT IS ALERTING AND NOT JUST A DOT. `alerting` in SUBSYSTEMS is not a
-- preference — it says whether a transition may be announced AT ALL, and a
-- subsystem the user does not want to hear about is one whose alert they switch
-- off, in the place that names it. These two rows are that place. bluetooth and
-- database have no rows because neither can meaningfully announce (one matters
-- only while commissioning, the other cannot report an outage through a stack
-- that reads its own rows out of the database). Audio is not like either: it is
-- the announcement path itself, and its going quiet is the most important thing
-- it could ever have to say.
--
-- ⚠ AND IT MAY HAVE TO SAY IT THROUGH ANOTHER SPEAKER. No audio action is
-- seeded here on purpose. The default channels are enough, and an audio action
-- would be a message about a broken speaker delivered to a possibly-broken
-- speaker. A user who wants it audible can add one and — since migration 2023 —
-- point it at a SPECIFIC other annunciator.

INSERT INTO alert_ (alert_id, name, description, priority, is_emergency,
                    enabled, created_at, message_template, system_key)
VALUES
  ('Alert.5ub50005-0000-4000-8000-000000000005',
   'Speaker Unavailable',
   'A configured audio output is no longer reported by the system. The house '
   || 'may have no way to sound an alarm locally.',
   'urgent', 0, 1, '2026-08-11T00:00:00.000Z',
   'A speaker this server uses is no longer connected.',
   'local_audio.unreachable'),

  ('Alert.5ub50006-0000-4000-8000-000000000006',
   'Speaker Restored',
   NULL,
   'normal', 0, 1, '2026-08-11T00:00:00.000Z',
   'The speaker is connected again.',
   'local_audio.reachable');

-- ── On `urgent` but not `is_emergency` ──────────────────────────────────────
-- Matched to `network.unreachable`, the closest existing analogue, minus the
-- emergency bit. Losing a speaker is urgent because it removes a capability the
-- user is relying on without any symptom they would otherwise notice; it is not
-- an emergency because nothing is happening YET — the failure it causes only
-- arrives later, when something else fires and cannot be heard.
--
-- ⚠ These two words are the pair docs/annunciators-and-sirens.md §6 wants
-- collapsed onto the LEVEL ladder. Written the way every sibling row is written,
-- deliberately, so that cleanup rewrites one vocabulary in one pass instead of
-- finding this row spelled a third way.
